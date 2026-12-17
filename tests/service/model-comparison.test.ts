import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeBooks } from '../../src/service/database-merge.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { modelComparisonSender } from '../../src/service/review/model-comparison-execution.js';
import { readHandling } from '../../src/service/review/review-ledger-facts.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { ReviewRunScopeRequest } from '../../src/shared/protocol.js';
import type { RuntimeExecutionConfig } from '../../src/shared/runtime-execution-config.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { seedModelEfforts } from '../support/model-effort-catalogue.js';
import { comparing, filler, finalizedDocument, sentPassages } from '../support/deliverable-review.js';
import { answered, CHAPTERS, importReadThroughBook, readThroughAnswer } from '../support/read-through-book.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// 换模型试读 (#1937): a real review over an authored book, then the same passages read once by another model. Real store, frozen plan,
// admission, gate, broker and tool loop under ordinary production; both transports are in process and open no socket.
const WHOLE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
const FIRST = { route: 'opencode-go', model: 'kimi-k3' } as const;
/** Recorded as taking tools by a live test item, with no recorded length; and one whose tools nothing records. */
const RECORDED = 'deepseek-v4.1-flash', UNRECORDED = 'glm-5.2';
const PASSAGE = CHAPTERS[1]!.paragraphs[1]!, QUOTE = '熟门熟路地穿过省城的老街', OTHER = '没有问过一个人';

let roots: ServiceTestRoots, governor: ModelRequestGovernor;
beforeEach(async () => { roots = await createServiceTestRoots('ai7-model-comparison-'); governor = new ModelRequestGovernor(); });
afterEach(async () => { governor.close(); await governor.whenIdle(); await roots.dispose(); });

const lineOf = (message: string, words: string): number => Number(new RegExp(`^\\[(\\d+)\\] \\[blk_[^\\]]+\\] \\([^)]*\\) .*${words}`, 'mu').exec(message)![1]);
const unit = (message: string, findings: readonly Record<string, unknown>[]) => answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: Number(/^审阅单元 (\d+)\//u.exec(message)![1]), findings });
const firstAnswer: CapturedOrdinaryAnswer = (_request, message) => !message.startsWith('审阅单元') ? { kind: 'adapter-failure', code: 'OTHER_STEP', message: 'none', status: 400 }
  : unit(message, message.includes(PASSAGE) ? [{ quote: QUOTE, blockOrdinal: lineOf(message, QUOTE), severity: 'should', note: '用词重复。', replacement: '熟练地穿过省城的老街' },
    { quote: OTHER, blockOrdinal: lineOf(message, OTHER), severity: 'note', note: '语气略重。', replacement: '没有问路' }] : []);

type Reply = { status?: number; text?: string; calls?: ReadonlyArray<readonly [string, Record<string, unknown>]>; cut?: true };
interface Sent { readonly url: string; readonly body: { model: string; reasoning_effort?: string; tools?: unknown[]; messages: Array<{ role: string; content: string }> } }

async function open(category = 'literary-expression', answer = firstAnswer, title = '合成长篇', prepare: (store: EditorialStore, bookId: string) => void | Promise<void> = () => undefined) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer);
  store.selectMainRoleModel(FIRST.route, FIRST.model);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const { bookId } = await importReadThroughBook(store, roots.inputRoot, title);
  await prepare(store, bookId);
  const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', store.getConfiguredModelRoleBinding('foreground-pro')!);
  const { reviewRunId } = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: [category], scope: WHOLE }, policy).projection.run!;
  await driver.drive(reviewRunId);
  const run = () => store.inspectReviewWorkspace(bookId, reviewRunId).run!;
  expect(run().categories[0]!.state).toBe('settled');
  const card = { reviewRunId, findingId: run().findings[0]!.findingId };
  const connection = store.getModelServiceRouteConnection(FIRST.route)!;
  const choose = (modelId: string, reasoningEffort?: string): RuntimeExecutionConfig => ({ modelConnectionId: connection.connectionId, modelId, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) });
  const sent: Sent[] = [], secret = { value: 'synthetic-placeholder' as string | null };
  let reply: (message: string, results: readonly string[]) => Reply = () => { throw new Error('nothing may be sent'); };
  const before: { hook: (() => void) | null } = { hook: null };
  const send = modelComparisonSender({ codeRoot: roots.codeRoot, requestGovernor: governor, secretResolver: { resolve: async () => secret.value },
    runtime: { scope: 'ordinary-production', nativeFetch: (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Sent['body'];
      sent.push({ url: String(url), body }); before.hook?.();
      const next = reply(body.messages.findLast((entry) => entry.role === 'user')!.content, body.messages.filter((entry) => entry.role === 'tool').map((entry) => entry.content));
      if (next.status !== undefined) return new Response('{"error":{"message":"synthetic"}}', { status: next.status });
      if (next.cut) return new Response('{"choices":[', { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ model: body.model, usage: { prompt_tokens: 20, completion_tokens: 7 }, choices: [next.calls === undefined
        ? { finish_reason: 'stop', message: { content: next.text } }
        : { finish_reason: 'tool_calls', message: { content: null, tool_calls: next.calls.map(([name, args], index) => ({ id: `call_${sent.length}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] }), { status: 200 });
    }) as typeof fetch } });
  const preview = (modelId: string, effort?: string) => store.modelComparison.preview({ ...card, executionConfig: choose(modelId, effort) });
  const start = (modelId: string, options: { receipt?: string; clientCommandId?: string; effort?: string } = {}) => store.modelComparison.start({ ...card, executionConfig: choose(modelId, options.effort),
    clientCommandId: options.clientCommandId ?? randomUUID(), receipt: options.receipt ?? preview(modelId, options.effort).receipt ?? '' }, send);
  return { store, capture, bookId, card, run, choose, preview, start, send, sent, secret, before, answers: (next: typeof reply) => { reply = next; }, close: () => store.close() };
}
type Session = Awaited<ReturnType<typeof open>>;

/** Every row of every relation except the trial's own two, so a write anywhere else shows. */
function everythingElse(): Record<string, string> {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    return Object.fromEntries(db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'review_model_comparison%' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' ORDER BY name`).all()
      .map((row) => [String(row.name), JSON.stringify(db.prepare(`SELECT * FROM "${String(row.name)}"`).all(), (_key, value: unknown) => typeof value === 'bigint' ? String(value) : value)]));
  } finally { db.close(); }
}
const trials = (): number => {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return Number(db.prepare('SELECT COUNT(*) n FROM review_model_comparisons').get()!.n); } finally { db.close(); }
};
const codeOf = async (work: Promise<unknown>): Promise<string> => { try { await work; return 'none'; } catch (error) { return (error as { code: string }).code; } };
const conditions = (session: Session, modelId: string) => Object.fromEntries(session.preview(modelId).conditions.map((entry) => [entry.id, entry.state]));

it('reads the one disputed passage under the same frozen contract, shows both results and writes nowhere else', async () => {
  const session = await open();
  try {
    const before = everythingElse(), defaults = JSON.stringify(session.store.getModelRoles());
    const shown = session.preview(RECORDED);
    expect(shown).toMatchObject({ categoryLabel: '文学性与表达改进', blocked: null, omittedPassages: 0, first: { providerLabel: 'OpenCode Go', effort: null }, expectedUsage: null, verdict: 'to-check',
      passages: [{ role: 'disputed', text: PASSAGE }] });
    expect(shown.conditions.filter((entry) => !['same', 'stated'].includes(entry.state))).toEqual([expect.objectContaining({ id: 'capacity', second: '待核对' })]);
    // Looking at it writes nothing and sends nothing.
    expect([everythingElse(), trials(), session.sent]).toEqual([before, 0, []]);

    session.answers((message, results) => results.length === 0 ? { calls: [['search_manuscript', { query: '省城', mode: 'exact' }]] }
      : { text: JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: 1, findings: [{ quote: '穿过省城的老街', blockOrdinal: 1, severity: 'must', note: '与前文不合。', replacement: '穿过青石镇的老街' },
        { quote: '原文没有这句', blockOrdinal: 1, severity: 'note', note: '编造的引文。', replacement: '无' }] }) });
    const result = await session.start(RECORDED, { receipt: shown.receipt! });
    expect(session.sent.map((entry) => [entry.url, entry.body.model])).toEqual(Array(2).fill(['https://opencode.ai/zen/go/v1/chat/completions', RECORDED]));
    // Only the disputed passage leaves, and the tool of the first reading finds nothing beyond it.
    const [request, after] = session.sent.map((entry) => JSON.stringify(entry.body));
    expect(request).toContain(PASSAGE);
    for (const words of CHAPTERS.flatMap((chapter) => [chapter.title, ...chapter.paragraphs]).filter((text) => text !== PASSAGE)) expect(after, words).not.toContain(words);
    expect(request).toContain('search_manuscript');

    const [firstItem, untouched] = result.first.items;
    expect(result).toMatchObject({ outcome: 'completed', stale: false, usage: { inputTokens: 40, outputTokens: 14 }, first: { items: [{ quote: QUOTE, replacement: '熟练地穿过省城的老街' }, { quote: OTHER }] },
      second: { items: [{ quote: '穿过省城的老街', replacement: '穿过青石镇的老街', severityLabel: '必须处理', touchesKept: null }] },
      pairs: [{ firstItemId: firstItem!.itemId, sameWording: false, sameSeverity: false }], onlyFirst: [untouched!.itemId], onlySecond: [] });
    expect(result.manualSteps).toEqual(['两次改法不同的有 1 处，需要你来定。', '只有一次提到的有 1 处，需要你对照原文核对。', '这次有 1 条引的文字在这几段里找不到，没有列出。']);
    // The card could start its own writing step from it: the change put into the card's own words.
    expect(result.usable).toEqual([{ itemId: result.second.items[0]!.itemId, text: '熟门熟路地穿过青石镇的老街', note: '与前文不合。' }]);
    expect(everythingElse()).toEqual(before);
    expect([trials(), JSON.stringify(session.store.getModelRoles())]).toEqual([1, defaults]);
    expect(session.store.modelComparison.inspect(session.card).comparison).toEqual(result);
  } finally { session.close(); }
});

const USABLE = [{ quote: '穿过省城的老街', blockOrdinal: 1, severity: 'should', note: '重复。', replacement: '穿过老街' }];
const reading = (findings: readonly Record<string, unknown>[] = USABLE) => ({ text: JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: 1, findings }) });

/** The editor types at the end of the disputed paragraph, as the manuscript's own input does. */
function edit(session: Session): void {
  const { store, run } = session, { manuscript, findings } = run(), { blockId } = findings[0]!;
  const view = store.getManuscriptWindowAt(manuscript.manuscriptId, manuscript.branchId, { kind: 'block', blockId }), block = view.blocks.find((entry) => entry.blockId === blockId)!;
  const at = [...new Intl.Segmenter().segment(block.text)].length;
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId, baseRevisionId: view.revisionId, blockId, windowStartBlockId: view.blocks[0]!.blockId,
    baseBlockDigest: block.digest, expectedJournalSequence: view.journalSequence, fromGrapheme: at, toGrapheme: at, insertText: '她后来提过。' });
}

it('keeps a result read for an earlier manuscript version readable and offers none of it for the new text', async () => {
  const session = await open();
  try {
    session.answers(() => reading());
    session.before.hook = () => edit(session);
    const late = await session.start(RECORDED);
    expect(late).toMatchObject({ outcome: 'completed', stale: true, usable: [], passages: [{ text: PASSAGE }], second: { items: [{ replacement: '穿过老街' }] } });
    expect(session.preview(RECORDED)).toMatchObject({ blocked: '原文已经改动，不能照原样再读。请重新审阅这一类。', receipt: null });
    session.before.hook = null;
    expect([await codeOf(session.start(RECORDED)), session.sent.length, trials()]).toEqual(['MODEL_COMPARISON_UNAVAILABLE', 1, 1]);
  } finally { session.close(); }
});

it('sends nothing to a recipient the editor has not confirmed or cannot use', async () => {
  const session = await open();
  try {
    const { store } = session, reference = store.getModelServiceRouteConnection(FIRST.route)!.credentialReference, { receipt } = session.preview(RECORDED);
    expect(session.preview(FIRST.model)).toMatchObject({ blocked: '这就是第一次用的模型。请换一个模型再试读。', receipt: null });
    expect(store.modelComparison.preview(session.card)).toMatchObject({ second: null, blocked: '请先选择要换用的模型。' });
    // Another model than the one read about, under the receipt of the first.
    expect(await codeOf(session.start(UNRECORDED, { receipt: receipt! }))).toBe('MODEL_COMPARISON_CHANGED');
    store.setModelServiceCredentialState(reference, 'needs-attention');
    expect(session.preview(RECORDED).blocked).toContain('需要处理');
    expect(await codeOf(session.start(RECORDED, { receipt: receipt! }))).toBe('MODEL_COMPARISON_UNAVAILABLE');
    // The same name under a key saved since is another recipient, and needs its own reading of the plan.
    store.setModelServiceCredentialState(reference, 'ready');
    expect(await codeOf(session.start(RECORDED, { receipt: receipt! }))).toBe('MODEL_COMPARISON_CHANGED');
    session.secret.value = null;
    expect(await codeOf(session.start(RECORDED))).toBe('MODEL_CONNECTION_CREDENTIAL_MISSING');
    expect([session.sent, trials()]).toEqual([[], 0]);
  } finally { session.close(); }
});

it('never sends an unconfirmed reading again, on its own, on a repeated command or after a restart', async () => {
  const session = await open();
  const clientCommandId = randomUUID(), { receipt } = session.preview(RECORDED), input = { ...session.card, executionConfig: session.choose(RECORDED), receipt: receipt! };
  try {
    session.answers(() => ({ cut: true }));
    const unknown = await session.start(RECORDED, { clientCommandId, receipt: receipt! });
    expect(unknown).toMatchObject({ outcome: 'outcome-unknown', second: { items: [] }, pairs: [], onlyFirst: [], manualSteps: [], usable: [] });
    expect(await session.start(RECORDED, { clientCommandId, receipt: receipt! })).toEqual(unknown);
    expect(session.sent).toHaveLength(1);
    // A service that stops after the send and before the answer leaves only what it recorded first.
    const stopped = async ({ beforeFirstSend }: { beforeFirstSend: () => void }): Promise<never> => { beforeFirstSend(); throw new TypeError('process ended'); };
    await expect(session.store.modelComparison.start({ ...input, clientCommandId: randomUUID() }, stopped)).rejects.toMatchObject({ code: 'MODEL_COMPARISON_INTERRUPTED' });
  } finally { session.close(); }
  const reopened = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  try { expect([reopened.modelComparison.inspect(session.card).comparison!.outcome, trials(), session.sent.length]).toEqual(['outcome-unknown', 2, 1]); } finally { reopened.close(); }
});

const usageOf = (session: Session) => session.store.inspectUsage({ range: 'all', groupBy: 'taskKind' });

it('counts what a trial spent as its own use, apart from the review it reads beside and from learning', async () => {
  const session = await open();
  try {
    const reviewed = usageOf(session), before = everythingElse();
    session.answers(() => reading());
    const { comparisonId } = await session.start(RECORDED);
    const after = usageOf(session);
    expect([after.totals.runCount - reviewed.totals.runCount, after.totals.inputTokens - reviewed.totals.inputTokens, after.totals.outputTokens - reviewed.totals.outputTokens]).toEqual([1, 20, 7]);
    // The review's own rows read exactly as before.
    expect(after.rows.filter((row) => row.key !== 'model-comparison')).toEqual(reviewed.rows);
    expect(after.rows.find((row) => row.key === 'model-comparison')).toMatchObject({ runCount: 1, byRoute: [{ route: FIRST.route, runCount: 1, inputTokens: 20, outputTokens: 7 }],
      runs: [{ runRecordId: comparisonId, taskIntentId: null, bookId: session.bookId, reviewRunId: session.card.reviewRunId, usageUnconfirmed: false, report: null }] });
    // 学习用量 is read from the learning relations, and no byte of them or of the review's has moved.
    expect([after.unconfirmedTrials, everythingElse()]).toEqual([0, before]);
    expect(session.store.inspectUsage({ range: 'all', groupBy: 'book', runRecordId: comparisonId }).detail).toMatchObject({ runRecordId: comparisonId, inputTokens: 20, outputTokens: 7 });
  } finally { session.close(); }
});

it('counts a trial whose outcome is unknown as sent, and says its use was not confirmed', async () => {
  const session = await open();
  try {
    const before = usageOf(session).totals.runCount, stop = new AbortController();
    session.answers(() => ({ cut: true }));
    await session.start(RECORDED);
    // Stopped once the request is out: the attempt stays what it is and nothing is asked again.
    session.before.hook = () => stop.abort();
    const { receipt } = session.preview(RECORDED);
    await expect(session.store.modelComparison.start({ ...session.card, executionConfig: session.choose(RECORDED), clientCommandId: randomUUID(), receipt: receipt! }, session.send,
      { signal: stop.signal, beforeSend: () => stop.signal.throwIfAborted(), settle: async (operation) => { stop.signal.throwIfAborted(); return operation(); } })).rejects.toBeDefined();
    expect(session.store.modelComparison.inspect(session.card).comparison).toMatchObject({ outcome: 'outcome-unknown', usage: null });
    const after = usageOf(session);
    expect([session.sent.length, trials(), after.totals.runCount - before, after.unconfirmedTrials]).toEqual([2, 2, 2, 2]);
    expect(after.rows.find((row) => row.key === 'model-comparison')!.runs.map((entry) => entry.usageUnconfirmed)).toEqual([true, true]);
  } finally { session.close(); }
});

it('leaves no request, record or use when it is stopped before anything left', async () => {
  const session = await open();
  try {
    const before = [everythingElse(), usageOf(session).totals], { receipt } = session.preview(RECORDED), stop = new AbortController();
    // The key is read last before a send: the press arrives there.
    Object.defineProperty(session.secret, 'value', { get: () => { stop.abort(); return 'synthetic-placeholder'; } });
    await expect(session.store.modelComparison.start({ ...session.card, executionConfig: session.choose(RECORDED), clientCommandId: randomUUID(), receipt: receipt! }, session.send,
      { signal: stop.signal, beforeSend: () => stop.signal.throwIfAborted(), settle: async (operation) => operation() })).rejects.toBeDefined();
    expect([stop.signal.aborted, session.sent.length, trials(), session.store.modelComparison.inspect(session.card).comparison]).toEqual([true, 0, 0, null]);
    expect([everythingElse(), usageOf(session).totals]).toEqual(before);
  } finally { session.close(); }
});

it('lists every further difference and calls the two readings 不可直接比较', async () => {
  const session = await open();
  try {
    seedModelEfforts(session.store, FIRST.route, { [RECORDED]: ['high'] });
    expect(conditions(session, UNRECORDED)).toMatchObject({ tools: 'to-check', capacity: 'to-check', effort: 'same', rules: 'same', request: 'same' });
    expect(session.preview(UNRECORDED)).toMatchObject({ verdict: 'to-check', blocked: null });
    const harder = session.preview(RECORDED, 'high');
    expect(harder.verdict).toBe('not-comparable');
    expect(harder.conditions.filter((entry) => entry.state === 'different')).toEqual([{ id: 'effort', label: '思考强度', first: '模型默认', second: 'high', state: 'different' }]);
    session.answers(() => reading());
    expect(await session.start(RECORDED, { effort: 'high' })).toMatchObject({ verdict: 'not-comparable', second: { recipient: { effort: 'high' } } });
    expect(session.sent[0]!.body.reasoning_effort).toBe('high');
  } finally { session.close(); }
});

it('says where a proposal touches a passage the editor locked, and offers it for no card', async () => {
  const session = await open();
  try {
    session.answers(() => reading());
    expect((await session.start(RECORDED)).usable).toHaveLength(1);
    const { manuscript, findings } = session.run(), { manuscriptId, branchId } = manuscript;
    session.store.setAiEditLocks({ manuscriptId, branchId, targets: [{ kind: 'block', blockId: findings[0]!.blockId }], locked: true, expectedLocksDigest: session.store.inspectAiEditLocks({ manuscriptId, branchId }).digest });
    const locked = session.store.modelComparison.inspect(session.card).comparison!;
    expect(locked.usable).toEqual([]);
    for (const { items } of [locked.first, locked.second]) for (const item of items) expect(item.touchesKept).toBe('这一段已锁定，不让 AI 改。');
  } finally { session.close(); }
});

it('leaves out a preference the editor has since stopped, says so, and sends none of its words', async () => {
  const words = '合成本书写法：老街一律写作旧街';
  let bookId = '';
  const session = await open('literary-expression', firstAnswer, '合成偏好', (store, id) => {
    bookId = id; store.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'book', bookId: id }, categoryId: 'literary-expression', text: words, effect: 'guide' });
  });
  try {
    session.answers(() => reading());
    expect(session.preview(RECORDED).conditions.find((entry) => entry.id === 'rules')).toMatchObject({ state: 'same', first: expect.stringContaining('1 条编辑偏好') as string });
    expect((await session.start(RECORDED)).verdict).toBe('to-check');
    expect(JSON.stringify(session.sent.at(-1)!.body)).toContain(words);
    const { itemId, revisionId, categoryId } = session.store.inspectGlobalAgent().items.find((item) => item.text === words)!, { receipt } = session.preview(RECORDED);
    session.store.recordLearningSupervision({ operation: 'deactivate', targets: [{ itemId, revisionId }], scope: { kind: 'book', bookId }, categoryId, effect: 'guide', text: '' });
    expect(await codeOf(session.start(RECORDED, { receipt: receipt! }))).toBe('MODEL_COMPARISON_CHANGED');
    const changed = session.preview(RECORDED);
    expect(changed.verdict).toBe('not-comparable');
    expect(changed.conditions.filter((entry) => entry.state === 'different')).toEqual([expect.objectContaining({ id: 'rules', second: expect.stringContaining('后来有改动，这次没有带上') as string })]);
    expect((await session.start(RECORDED)).outcome).toBe('completed');
    expect(JSON.stringify(session.sent.at(-1)!.body)).not.toContain(words);
    expect(session.sent).toHaveLength(2);
  } finally { session.close(); }
});

it('takes the places that answer one another for a judgement across chapters, and names the step it does not repeat', async () => {
  const session = await open('read-through', readThroughAnswer);
  try {
    const finding = session.run().findings.find((entry) => entry.quote === '钥匙只有一把')!, card = { ...session.card, findingId: finding.findingId };
    const shown = session.store.modelComparison.preview({ ...card, executionConfig: session.choose(RECORDED) });
    expect(shown.passages.map((entry) => [entry.role, entry.text])).toEqual([['disputed', CHAPTERS[0]!.paragraphs[2]], ['related', CHAPTERS[4]!.paragraphs[1]]]);
    expect(shown.conditions.filter((entry) => entry.state === 'different').map((entry) => entry.id)).toEqual(['stages']);
    session.answers((message) => ({ text: JSON.stringify({ schema: 'ai7.read-through.window-result/1', unitOrdinal: 1, ledger: [], candidates: [{ claim: '后文已有备用钥匙，不算矛盾。', severity: 'note', clauseId: 'read-through/2',
      block: lineOf(message, '钥匙只有一把'), quote: '钥匙只有一把', premises: [] }] }) }));
    const result = await session.store.modelComparison.start({ ...card, executionConfig: session.choose(RECORDED), clientCommandId: randomUUID(), receipt: shown.receipt! }, session.send);
    expect(result).toMatchObject({ outcome: 'completed', verdict: 'not-comparable', second: { items: [{ quote: '钥匙只有一把', note: '后文已有备用钥匙，不算矛盾。', replacement: null }] }, usable: [], pairs: [{ sameReason: false }] });
    expect(result.manualSteps).toEqual(['这次有 1 条只说了问题，没有给出改法。']);
  } finally { session.close(); }
});

it('accepts a citation of a long deliverable only where this one request carried it', async () => {
  // Thirty-five sections: more than one request takes, so the trial carries most of the document and not all of it (#1938).
  const told = '林晚熟门熟路地穿过邻县的老街，问过三个人。';
  const session = await open('cross-deliverable-consistency', comparing([{ quote: QUOTE, needle: '问过三个人' }]), '合成长篇', async (store, bookId) => {
    await finalizedDocument(store, roots.inputRoot, bookId, 'news-release', '新闻稿', [told, ...Array.from({ length: 1_110 }, (_, index) => filler(index + 1, 20))]);
  });
  try {
    const known = session.capture.wireRequests.flatMap((request) => sentPassages(request.messages.findLast((message) => message.role === 'user')!.content));
    let absent = '';
    session.answers((message) => {
      const given = sentPassages(message), refs = new Set(given.map((passage) => passage.ref)), at = { blockOrdinal: lineOf(message, QUOTE), severity: 'must' };
      absent = known.find((passage) => !refs.has(passage.ref))!.ref;
      return reading([{ ...at, quote: QUOTE, note: '与新闻稿说法不一。', clauseId: given.find((passage) => passage.text.includes('问过三个人'))!.ref },
        { ...at, quote: OTHER, note: '这次没有带上的段落。', clauseId: absent }]);
    });
    const result = await session.start(RECORDED);
    expect(absent).not.toBe('');
    expect(result).toMatchObject({ outcome: 'completed', second: { items: [{ quote: QUOTE, note: '与新闻稿说法不一。' }] } });
    expect(result.second.items).toHaveLength(1);
    expect(result.manualSteps).toContain('这次有 1 条引的文字在这几段里找不到，没有列出。');
  } finally { session.close(); }
});

it('writes only through the card’s own step, and leaves the trial readable once the finding is settled', async () => {
  const session = await open();
  try {
    session.answers(() => reading());
    const { usable: [taken] } = await session.start(RECORDED), { store } = session, { manuscript, findings } = session.run(), finding = findings[0]!;
    const text = (): string => store.getManuscriptWindowAt(manuscript.manuscriptId, manuscript.branchId, { kind: 'block', blockId: finding.blockId }).blocks.find((block) => block.blockId === finding.blockId)!.text;
    expect(text()).toBe(PASSAGE);
    store.applyChangeSuggestion({ manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId, windowStartBlockId: finding.blockId, markId: finding.markId!, clientEffectId: randomUUID(),
      interaction: 'accept-edited-and-apply', editedText: taken!.text, reason: null });
    expect(text()).toBe(PASSAGE.replace(QUOTE, '熟门熟路地穿过老街'));
    expect(store.modelComparison.inspect(session.card).comparison).toMatchObject({ outcome: 'completed', stale: true, usable: [], second: { items: [{ replacement: '穿过老街' }] } });
  } finally { session.close(); }
});

describe('once the editor has taken the words of a trial (#1958 B1)', () => {
  const TRIED = '熟门熟路地穿过老街', SUGGESTED = '熟练地穿过省城的老街';
  async function taken(session: Session, words = TRIED) {
    session.answers(() => reading());
    expect((await session.start(RECORDED)).usable[0]!.text).toBe(TRIED);
    const { store, bookId } = session, { manuscript, findings } = session.run(), finding = findings[0]!;
    const { card } = store.applyChangeSuggestion({ manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId, windowStartBlockId: finding.blockId, markId: finding.markId!, clientEffectId: randomUUID(),
      interaction: 'accept-edited-and-apply', editedText: words, reason: null }) as { card: { suggestion: { decision: { decisionId: string; fromTrial?: string } } } };
    return { store, bookId, finding: session.run().findings[0]!, decision: card.suggestion.decision };
  }
  /** Every learning observation that names this finding or this decision, however it was taken in. */
  const learned = (session: Session, decisionId: string) => {
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try {
      return { signals: db.prepare('SELECT count(*) n FROM learning_signals WHERE instr(canonical_json, ?) > 0').get(decisionId)!.n, events: db.prepare("SELECT count(*) n FROM learning_material_event_versions WHERE instr(canonical_json, ?) > 0").get(decisionId)!.n,
        listed: JSON.stringify(session.store.inspectLearningAudit({})).includes(decisionId) };
    } finally { db.close(); }
  };

  it('says the words that stand in the manuscript and where they came from, on the card, the mark and the exported report', async () => {
    const session = await open();
    try {
      const { store, bookId, finding, decision } = await taken(session);
      expect(finding).toMatchObject({ status: 'handled', replacement: SUGGESTED, written: { text: TRIED, from: 'trial' } });
      expect(finding.written!.model).toMatch(/DeepSeek/u);
      expect(decision.fromTrial).toBe(finding.written!.model);
      const { run } = store.generateReviewReport(bookId, session.card.reviewRunId), entry = run!.report!.record.findings!.entries.find((row) => row.findingIds.includes(finding.findingId))!;
      expect(entry.suggestedText).toBe(TRIED);
      const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
      try { expect(readHandling(db, [session.card.reviewRunId]).get(`${session.card.reviewRunId}/${finding.findingId}`)!.written).toEqual(finding.written); } finally { db.close(); }
      // The feedback region reads the same words, and no longer calls the suggestion adopted.
      expect(store.findingDialogue.inspect(session.card).adoptedWording).toEqual(finding.written);
      expect(entry.adopted).toBe(`已写进稿件，来自换模型试读（${finding.written!.model}）。AI7 原来建议改为「${SUGGESTED}」。`);
    } finally { session.close(); }
  });

  it('teaches nothing: neither the first suggestion nor the trial counts as what the editor wanted', async () => {
    const session = await open();
    try {
      const { decision } = await taken(session);
      expect(learned(session, decision.decisionId)).toEqual({ signals: 0, events: 0, listed: false });
    } finally { session.close(); }
  });

  it('is pending again once undone, remembers what had been written, and still teaches nothing', async () => {
    const session = await open();
    try {
      const { store, decision, finding } = await taken(session), { manuscript } = session.run();
      store.reverseAppliedChangeSuggestion({ manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId, windowStartBlockId: finding.blockId, markId: finding.markId!, clientEffectId: randomUUID() });
      const now = session.run().findings[0]!;
      expect([now.status, now.written]).toEqual(['pending', undefined]);
      expect(store.findingDialogue.inspect(session.card).adoptedWording).toMatchObject({ text: TRIED, from: 'trial' });
      expect(learned(session, decision.decisionId)).toEqual({ signals: 0, events: 0, listed: false });
    } finally { session.close(); }
  });

  it('names a 修正 adopted in 反馈 as that, even where a trial had put it in the same words', async () => {
    const session = await open();
    try {
      session.answers(() => reading());
      await session.start(RECORDED);
      const { store, card } = session, text = JSON.stringify({ answer: '合成回复', revision: { observation: '合成说明', replacement: TRIED } });
      const { revisions: [revision] } = await store.findingDialogue.follow({ ...card, question: '合成追问', basedOnRevisionId: null, clientCommandId: randomUUID() },
        async (connection, _message, beforeSend) => {
          beforeSend();
          return { kind: 'answered', text, binding: { kindId: 'review-finding-dialogue', promptContractDigest: 'a'.repeat(64), route: connection.route, model: connection.model,
            operationalScope: 'ordinary-production', policyRuleId: 'ordinary-production-review-finding-dialogue', fixtureSha256: null } };
        });
      store.findingDialogue.adopt({ ...card, revisionId: revision!.revisionId, clientCommandId: randomUUID() });
      expect(session.run().findings[0]!.written).toEqual({ text: TRIED, from: 'revision' });
    } finally { session.close(); }
  });

  it('keeps words the editor changed as the editor’s own, which learning may read', async () => {
    const session = await open();
    try {
      const { finding, decision } = await taken(session, '熟门熟路地穿过那条老街');
      expect(finding.written).toEqual({ text: '熟门熟路地穿过那条老街', from: 'editor' });
      expect(decision.fromTrial).toBeUndefined();
      expect(learned(session, decision.decisionId)).toEqual({ signals: 1, events: 2, listed: true });
    } finally { session.close(); }
  });
});

it('travels with its Book into another library, for that Book alone', async () => {
  const session = await open(), other = join(dirname(roots.dataRoot), 'other-data');
  session.answers(() => reading());
  const told = await session.start(RECORDED);
  session.close();
  (await EditorialStore.open(other, roots.codeRoot)).close();
  const db = new DatabaseSync(join(other, 'store', 'ai7.sqlite'));
  try {
    db.prepare('ATTACH DATABASE ? AS src').run(join(roots.dataRoot, 'store', 'ai7.sqlite'));
    mergeBooks(db, [session.bookId], { source: roots.dataRoot, target: other });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { db.close(); }
  const merged = await EditorialStore.open(other, roots.codeRoot);
  try { expect(merged.modelComparison.inspect(session.card).comparison).toMatchObject({ comparisonId: told.comparisonId, outcome: 'completed', second: { items: [{ replacement: '穿过老街' }] } }); } finally { merged.close(); }
});
