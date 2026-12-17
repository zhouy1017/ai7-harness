import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { inspectMemory, activeBackgroundMemories, changeMemory, memoryHistory, missingBookMemory } from '../../src/service/learning/governance.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorialStore } from '../../src/service/store.js';
import type { LaunchPolicyProjection } from '../../src/shared/protocol.js';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { allowedProductionBindingOf, ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { legacyFixtureService } from '../support/upgrade-sample1.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { ADMITTED_BASELINE_DOCX, composeRevisedDocx, sourceSpanText } from '../support/composed-fixture.js';

let roots: ServiceTestRoots, store: EditorialStore, owner: BaselineAnalysisExecutionOwner;
let book: Awaited<ReturnType<typeof importSample1Book>>;
let sent: Array<{ model: string; messages: Array<{ role: string; content: string }>; tools?: unknown[] }>;
let tidy: (source: Array<{ exampleId: string; beforeDigest: string; afterDigest: string }>) => unknown;
let credential: () => string | null;
let answer: () => Promise<Response>;
const budget = { maxPasses: 2, totalTokens: 40_000, perPassTokens: 20_000 };
const inspect = () => store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
function response(proposals: unknown[] = []): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ proposals }) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 80 } }), { status: 200 });
}
function edit(text = '校订', index = 0): void {
  const view = store.getManuscriptWindow(book.manuscriptId, book.branchId, null), block = view.blocks[index]!;
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId,
    baseRevisionId: view.revisionId, blockId: block.blockId, windowStartBlockId: view.blocks[0]!.blockId,
    baseBlockDigest: block.digest, expectedJournalSequence: view.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: text });
}
function enable(): void { store.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: inspect().controlEntries, offerDigest: inspect().curation!.offerDigest!, curation: budget }); }
async function run(): Promise<void> {
  owner.setBackgroundIdle(true); owner.startLearningCuration(store);
  await owner.whenIdle();
}

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-curation-');
  store = undefined!;
  owner = undefined!;
});

async function setupBook(): Promise<void> {
  book = await importSample1Book(store, roots.codeRoot, '学习整理样书');
  const connection = store.saveModelServiceConnection('Synthetic curation transport', null, 'needs-attention', 'opencode-go');
  store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', 'opencode-go');
  store.selectModelServiceRoute('opencode-go');
  tidy = examples => examples.map(({ exampleId, beforeDigest, afterDigest }) => ({ exampleId, beforeDigest, afterDigest, editorialDimension: 'typos-and-usage' }));
  credential = () => 'synthetic-curation-test-placeholder';
  sent = []; answer = async () => response();
}
/** Opens the launch this store's chosen service gives, under the policy of the version that resolves it. */
function bind(resolve: (...args: Parameters<typeof resolveSourceCheckoutLaunchPolicySync>) => LaunchPolicyProjection = resolveSourceCheckoutLaunchPolicySync): void {
  const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!;
  const binding = { ...allowed, credentialReference: store.getModelServiceRouteConnection('opencode-go')!.credentialReference! };
  const flash = { ...binding, model: 'deepseek-v4-flash', reasoningEffort: 'low' };
  const pro = { ...binding, reasoningEffort: 'high' };
  const policy = resolve(roots.codeRoot, 'ordinary-production', binding, binding, { pro, flash });
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy,
    learningBinding: role => ({ ...(role === 'underlying-flash' ? flash : pro), scope: 'ordinary-production', runBudgetCeiling: 'unset' }),
    live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  owner = new BaselineAnalysisExecutionOwner({ ledger: store.baselineAnalysisLedger, requestGovernor: new ModelRequestGovernor(),
    launchPolicy: policy, currentLaunchPolicy: () => policy, fixture: null,
    secretResolver: { resolve: async () => credential() },
    production: { scope: 'ordinary-production', nativeFetch: async (_url, input) => {
      const request = JSON.parse(String(input?.body));
      sent.push(request);
      const data = JSON.parse(request.messages.find((entry: { role: string }) => entry.role === 'user').content);
      if (Array.isArray(data)) return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: tidy(data) }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 80 } }));
      return answer();
    } } });
}
afterEach(async () => { await owner?.dispose(); store?.markCleanShutdown(); store?.close(); await roots.dispose(); });

describe('enabled learning curation through real Task/Run, DSH and final gate', () => {
  beforeEach(async () => {
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    await setupBook();
    bind();
  });

  it('uses the real idle lane and both bound models, then rechecks evidence, usage and editor controls', async () => {
    const learning = store.backgroundLearning;
    const { controlEntries, offer } = learning.inspect();
    learning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget });
    edit('修改甲'); edit('修改乙', 1); edit('修改丙', 2);
    await run();
    expect(sent.length).toBe(0);
    tidy = examples => examples.map(e => ({ id: Reflect.get(e,'id'), digest: Reflect.get(e,'digest'), dimension: 'typos-and-usage', weight: 'supporting' }));
    answer = async () => response([{ rule: '统一标点格式', conditions: [], exceptions: [], dimension: 'typos-and-usage',
      scope: 'book', sources: ['e1','e2','e3'], explicit: null, conflicts: [] }]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000);
    try { await run(); } finally { clock.mockRestore(); }
    expect(sent.map(s => s.model)).toEqual([learning.current()!.grant.tidying.model, learning.current()!.grant.synthesis.model]);
    expect(sent.every(s => !s.tools?.length)).toBe(true);
    expect(learning.inspect()).toMatchObject({ queued: 0, recentPasses: [{ state: 'completed', tokensUsed: 360 }],
      passStatus: [{ outcome: 'completed', events: 3, reservedTokens: 20_000, usedTokens: 360, automaticRetry: false }] });
    const { host } = learning;
    const current = () => activeBackgroundMemories(host, book.bookId);
    expect(current()).toMatchObject([{ origin: 'automatic', basis: { kind: 'behaviour', independentEvents: 3 } }]);
    const memory = current()[0]!;
    const frozen = changeMemory(host, { itemId: memory.itemId, expectedVersionId: memory.versionId, action: 'freeze' });
    expect(current()).toEqual([]);
    changeMemory(host, { itemId: memory.itemId, expectedVersionId: frozen.versionId, action: 'retire' });
    expect(inspectMemory(host, { bookId: null }).items[0]?.state).toBe('retired');
    expect(memoryHistory(host, { itemId: memory.itemId }).versions.map(v => v.state)).toEqual(['retired','frozen','active']);
  });

  it('checks editor changes against the exact review plan even when it started without background memory', async () => {
    const learning = store.backgroundLearning;
    const { controlEntries, offer } = learning.inspect();
    learning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget });
    await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
    edit('合成甲'); edit('合成乙', 1); edit('合成丙', 2);
    const prepare = () => {
      let work = store.createReviewRunPreparationWork(book.bookId, ['typos-and-usage'],
        { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, store.baselineAnalysisLedger.launch.policy!);
      while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
      const category = work.projection!.run!.categories[0]!;
      return () => missingBookMemory(learning.host, category.taskIntentId!, category.planEnvelopeDigest!);
    };
    const missing = prepare();
    tidy = examples => examples.map(e => ({ id: Reflect.get(e,'id'), digest: Reflect.get(e,'digest'), dimension: 'typos-and-usage', weight: 'supporting' }));
    answer = async () => response([{ rule: '统一标点格式', conditions: [], exceptions: [], dimension: 'typos-and-usage',
      scope: 'book', sources: ['e1','e2','e3'], explicit: null, conflicts: [] }]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000);
    try { await run(); } finally { clock.mockRestore(); }
    const automatic = activeBackgroundMemories(learning.host, book.bookId)[0]!;
    expect(automatic.origin).toBe('automatic');
    expect(missing()).toBe(false);
    const edited = changeMemory(learning.host, { action: 'edit', itemId: automatic.itemId, expectedVersionId: automatic.versionId,
      rule: '保留对话中的原有标点', conditions: [], exceptions: [] });
    expect(missing()).toBe(true);
    expect(prepare()()).toBe(false);
    changeMemory(learning.host, { action: 'deactivate', itemId: edited.itemId, expectedVersionId: edited.versionId });
    expect(missing()).toBe(false);
  });

  it('keeps old local learning capture inert until an explicit finite envelope exists', async () => {
    edit(); await run();
    expect(sent).toHaveLength(0);
    expect(inspect().curation).toMatchObject({ available: true, envelope: null, passesUsed: 0 });
    enable(); await run();
    expect(sent).toHaveLength(2);
    expect(inspect().curation).toMatchObject({ passesUsed: 1, reservedTokens: 20_000 });
    expect(inspect().items).toEqual([]);
    await run(); expect(sent).toHaveLength(2);
  });

  it('sends exact typed before/after and publishes a proposal with real lineage, without activation or votes', async () => {
    enable(); edit('e\u0301"\\😀');
    const signal = inspect().signals[0]!;
    const source = store.inspectManualLearningSource(signal.signalId).members[0]!;
    answer = async () => response([{ title: '保持语句简洁', editorialDimension: 'typos-and-usage', confidence: 0.6, exampleIds: ['e1'] }]);
    await run();
    expect(sent).toHaveLength(2); expect(sent[0]!.tools ?? []).toEqual([]);
    expect(sent[0]).toMatchObject({ model: 'deepseek-v4-flash', response_format: { type: 'json_object' } });
    expect(sent[1]!.model).not.toBe(sent[0]!.model);
    const packet = JSON.parse(sent[1]!.messages.find((entry) => entry.role === 'user')!.content);
    expect(packet.examples).toEqual([{ exampleId: 'e1', sourceRef: 's1', sourceKind: 'manual-edit-journal', operation: 'edit',
      before: [source.beforeText], after: [source.afterText] }]);
    const memory = inspect().items[0]!;
    expect(memory.usable).toBe(false);
    expect(memory.current).toMatchObject({ state: 'proposed', actor: 'AI7', signalIds: [signal.signalId], positiveExamples: [], negativeExamples: [] });
    expect(memory.sources?.[0]).toMatchObject({ sourceKind: 'manual-edit-journal', signalId: signal.signalId });
    expect(memory.sources?.[0]?.source).not.toHaveProperty('decisionId');
    store.acceptEditorialMemory({ itemId: memory.current.itemId, expectedVersionId: memory.current.versionId, actionId: randomUUID() });
    expect(store.inspectHouseReviewPreference().current?.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '保持语句简洁', sources: expect.arrayContaining([expect.objectContaining({ decisionId: null, sourceKey: memory.sources![0]!.sourceKey })]) })]));
    store.changeEditorialLearning({ kind: 'material', signalId: signal.signalId });
    expect(inspect().items[0]!.usable).toBe(false);
    expect(store.inspectHouseReviewPreference().current?.lines.some((line) => line.owner?.itemId === memory.current.itemId)).toBe(false);
  });

  it.each([1, 2, 3])('releases an unsent batch after missing credential read %i and sends it once after recovery', async missingRead => {
    enable(); edit();
    let reads = 0;
    credential = () => ++reads === missingRead ? null : 'synthetic-present';
    await run();
    expect(sent).toHaveLength(0);
    expect(inspect().curation).toMatchObject({ passesUsed: 0, reservedTokens: 0 });
    credential = () => 'synthetic-present';
    await Promise.all([run(), run()]);
    await run();
    expect(sent).toHaveLength(2);
    expect(inspect().curation).toMatchObject({ passesUsed: 1, reservedTokens: 20_000 });
  });

  it.each(['underlying-flash', 'underlying-pro'] as const)('binds confirmation to the disclosed %s recipient', async changed => {
    const offer = inspect();
    const launch = store.baselineAnalysisLedger.launch;
    const flash = launch.learningBinding!('underlying-flash')!;
    const other = store.saveModelServiceConnection('Synthetic second channel', null, 'ready', 'openai-platform');
    store.selectUnderlyingModel({ roleId: changed, route: 'openai-platform', modelId: 'alternate-model' });
    const replacement = store.getConfiguredModelRoleBinding(changed)!;
    expect(replacement.credentialReference).toBe(other.credentialReference);
    const pro = launch.learningBinding!('underlying-pro')!;
    const selected = { ...flash, ...(changed === 'underlying-flash' ? allowedProductionBindingOf(replacement, 'fast-interaction') : allowedProductionBindingOf(replacement))!,
      credentialReference: replacement.credentialReference };
    const roles = { pro: changed === 'underlying-pro' ? selected : pro, flash: changed === 'underlying-flash' ? selected : flash };
    const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', pro, pro, roles);
    store.baselineAnalysisLedger.bindLaunch({ ...launch, policy, learningBinding: role => role === 'underlying-flash' ? roles.flash : roles.pro });
    expect(inspect().curation!.offerDigest).not.toBe(offer.curation!.offerDigest);
    expect(() => store.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: offer.controlEntries,
      curation: budget, offerDigest: offer.curation!.offerDigest! })).toThrow(/重新查看并确认/u);
    edit(); await run();
    expect(sent).toEqual([]);
    expect(inspect().curation!.envelope).toBeNull();
    enable();
    const envelope = inspect().curation!.envelope!;
    expect(changed === 'underlying-flash' ? envelope.tidying?.binding : envelope.binding).toMatchObject(replacement);
  });

  it('attributes each proposal only to the retained examples it cites', async () => {
    enable(); edit('修改甲'); edit('修改乙', 1); edit('修改丙', 2);
    const signalIds = inspect().signals.map(signal => signal.signalId).reverse();
    tidy = items => items.slice(1).map(({ exampleId, beforeDigest, afterDigest }) => ({ exampleId, beforeDigest, afterDigest, editorialDimension: 'typos-and-usage' }));
    answer = async () => response(['e2','e3'].map(id => ({ title: id, editorialDimension: 'typos-and-usage', confidence: 0.5, exampleIds: [id] })));
    await run();
    const items = inspect().items.map(entry => entry.current).sort((a,b) => a.title.localeCompare(b.title));
    expect(items.map(item => item.signalIds)).toEqual([[signalIds[1]], [signalIds[2]]]);
    expect(items.map(item => 'sources' in item && item.sources.map(source => source.signalId))).toEqual([[signalIds[1]], [signalIds[2]]]);
  });

  it('holds a changed sample digest before any Pro request or proposal', async () => {
    enable(); edit();
    tidy = ([item]) => [{ ...item, afterDigest: '0'.repeat(64), editorialDimension: 'typos-and-usage' }];
    await run(); await run();
    expect(sent).toHaveLength(1);
    expect(inspect().items).toEqual([]);
  });

  it('withholds a whole oversized source and never silently sends a prefix', async () => {
    enable();
    for (const index of [0, 1]) { for (let i = 0; i < 6; i += 1) edit('字'.repeat(200), index); edit('替换标识', index); }
    const search = store.createSearch(book.manuscriptId, book.branchId, '替换标识');
    while (!store.advanceSearch(search.searchId).done) { /* bounded preparation */ }
    const preview = store.prepareReplacement(search.searchId, '结果', []);
    while (!store.advanceReplacementWork(preview.previewId).done) { /* complete group */ }
    store.freezeReplacement(preview.previewId, []);
    while (!store.advanceReplacementWork(preview.previewId).done) { /* validate */ }
    store.commitReplacement(preview.previewId); await run();
    expect(sent).toEqual([]); expect(inspect().curation?.passesUsed).toBe(0);
    const bundle = store.prepareLearningCuration(book.bookId, [inspect().signals[0]!.signalId]);
    expect(bundle).toMatchObject({ state: 'held', emittedText: null });
    expect(bundle.coverage).toEqual([{ signalId: inspect().signals[0]!.signalId, state: 'held', reason: 'whole-bundle-held' }]);
  });

  it('rechecks exclusions after a real response and retains the spent pass without publishing', async () => {
    enable(); edit();
    answer = async () => {
      store.changeEditorialLearning({ kind: 'material', signalId: inspect().signals[0]!.signalId });
      return response([{ title: '保持语句简洁', editorialDimension: 'typos-and-usage', confidence: 0.7, exampleIds: ['e1'] }]);
    };
    await run();
    expect(sent).toHaveLength(2); expect(inspect().items).toEqual([]);
    expect(inspect().curation?.passesUsed).toBe(1);
    await run(); expect(sent).toHaveLength(2);
  });

  it('rejects invented example references and does not retry an uncertain response', async () => {
    enable(); edit();
    answer = async () => response([{ title: '保持语句简洁', editorialDimension: 'typos-and-usage', confidence: 0.7, exampleIds: ['invented'] }]);
    await run(); expect(inspect().items).toEqual([]);
    edit('新改动', 1); answer = async () => new Response('{"choices":[', { status: 200 });
    await run(); await run();
    expect(sent).toHaveLength(4); expect(inspect().curation?.passesUsed).toBe(2);
    expect(inspect().items).toEqual([]);
  });

  it.each(['suggestions', 'accepted-baseline'] as const)('curates the actual Word %s pair without inventing a decision', async (mode) => {
    enable();
    const file = join(roots.inputRoot, `curation-${mode}.docx`), before = { block: 9, from: 0, to: 5 }, after = { block: 10, from: 0, to: 6 };
    await composeRevisedDocx(file, { source: ADMITTED_BASELINE_DOCX, title: 'Word 学习样例', paragraphs: [{ runs: [
      { text: { block: 8, from: 0, to: 10 } },
      { text: before, revision: { kind: 'del', author: '原修订作者', date: '2026-10-25T00:00:00Z' } },
      { text: after, revision: { kind: 'ins', author: '原修订作者', date: '2026-10-25T00:00:00Z' } },
    ] }] });
    const draft = await store.stageSelectedManuscript(randomUUID(), file);
    const review = store.prepareNewBookReview(draft.draftId, draft.draftVersion,
      { kind: 'new-book', choiceId: 'new-book', confirmedTitle: 'Word 学习样例' }, false, 'retain',
      { mode, learnFromEdits: true, acceptedBaselineConfirmed: mode === 'accepted-baseline' });
    const commitId = randomUUID();
    await store.commitNewBookImport({ draftId: draft.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
    await store.acknowledgeImportCompletion(commitId);
    await run();
    expect(sent).toHaveLength(2);
    const packet = JSON.parse(sent[1]!.messages.find((entry) => entry.role === 'user')!.content);
    expect(packet.examples).toEqual([{ exampleId: 'e1', sourceRef: 's1', sourceKind: 'word-tracked-edit', operation: 'replace', intakeMode: mode,
      before: [{ kind: 'text', text: await sourceSpanText(ADMITTED_BASELINE_DOCX, before) }],
      after: [{ kind: 'text', text: await sourceSpanText(ADMITTED_BASELINE_DOCX, after) }] }]);
  });

  it('retains a pending Run and its budget across restart without retrying its batch', async () => {
    enable(); edit();
    const pending = store.nextLearningCuration()!;
    expect(pending.runRecordId).toMatch(/^[0-9a-f-]{36}$/u);
    const launch = store.baselineAnalysisLedger.launch;
    await owner.dispose(); store.markCleanShutdown(); store.close();
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot); store.baselineAnalysisLedger.bindLaunch(launch);
    store.baselineAnalysisLedger.reconcileCuration();
    expect(inspect().curation).toMatchObject({ passesUsed: 1, reservedTokens: 20_000,
      recentRuns: [expect.objectContaining({ runRecordId: pending.runRecordId, state: 'interrupted' })] });
    expect(store.nextLearningCuration()).toBeNull(); expect(sent).toEqual([]);
  });
});

describe.each([
  ['v38', '7bea0e75d2c5de10484f0b0c0f981c051628b662'],
  ['v39', '2f2d909c916f842afd5ba13f9a72ef9db8e1263a'],
] as const)('a learning authorization given under the earlier policy (%s)', (version, revision) => {
  async function authorizedEarlier(authorize: () => void): Promise<void> {
    // Only the historical service may initialize the root that records the earlier authorization.
    const earlier = await legacyFixtureService(roots.dataRoot, roots.codeRoot, revision);
    store = await earlier.EditorialStore.open(roots.dataRoot, earlier.checkout) as unknown as EditorialStore;
    await setupBook();
    bind((_root, ...args) => earlier.resolveSourceCheckoutLaunchPolicySync(earlier.checkout, ...args));
    authorize(); edit();
    expect(store.pendingLearningControl() ?? store.backgroundLearning.current()).not.toBeNull();
    await owner.dispose(); store.markCleanShutdown(); store.close();
    store = undefined!; owner = undefined!;
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    bind();
  }

  it('sends nothing for organizing until the editor confirms again, then asks without a title length limit', async () => {
    await authorizedEarlier(enable);
    await run();
    expect(sent).toEqual([]);
    const { curation } = inspect();
    expect(curation).toMatchObject({ available: true, envelope: { policy: { providerProcessingVersion: version } }, passesUsed: 0, reservedTokens: 0 });
    expect(curation!.offerDigest).toMatch(/^[0-9a-f]{64}$/);
    enable(); await run();
    expect(inspect().curation).toMatchObject({ envelope: { policy: { providerProcessingVersion: 'v40' } }, passesUsed: 1 });
    expect(sent).toHaveLength(2);
    const prompt = sent[1]!.messages.filter((entry) => entry.role === 'system').map((entry) => entry.content).join('\n');
    expect(prompt).not.toMatch(/标题不超过|160/);
    for (const kept of ['最多三项', 'exampleIds 必须引用实际样例', '不要复制姓名、稿件原句或内部备注到通用偏好', '不得启用或修改稿件']) expect(prompt).toContain(kept);
  }, 120_000);

  it('keeps automatic learning collecting and offers the same authorization again before anything is sent', async () => {
    const authorize = () => { const { controlEntries, offer } = store.backgroundLearning.inspect();
      store.backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget }); };
    await authorizedEarlier(authorize);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000);
    try {
      await run();
      expect(sent).toEqual([]);
      const waiting = store.backgroundLearning.inspect();
      expect(waiting).toMatchObject({ state: 'awaiting-authorization', queued: 1, recentPasses: [] });
      expect(waiting.offer).not.toBeNull();
      authorize(); await run();
    } finally { clock.mockRestore(); }
    expect(sent.length).toBeGreaterThan(0);
    expect(store.backgroundLearning.inspect()).toMatchObject({ queued: 0, grant: { passesUsed: 1 } });
  }, 120_000);
});
