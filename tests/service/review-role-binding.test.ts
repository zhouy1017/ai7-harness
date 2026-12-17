import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { resolveSourceCheckoutLaunchPolicySync, type ConfiguredProviderBinding } from '../../src/service/launch-policy.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import { BASELINE_ANALYSIS_TASK_GOAL, type ReviewRunScopeRequest } from '../../src/shared/protocol.js';
import { frozenConnectionRefusal } from '../../src/service/model-search-settings.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { comprehensiveOffer, previewed } from '../support/comprehensive-review.js';
import { importReadThroughBook, readThroughAnswer } from '../support/read-through-book.js';
import { seedModelEfforts } from '../support/model-effort-catalogue.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Issue #1887: one whole-book review scans and reads through under one named role and recipient, from its preview to the request that
// leaves. Real store, preview, launch, driver and gate over an authored book; the transport is in process and refuses any other endpoint.
const shipped = vi.hoisted(() => ({ mixed: false, kind: null as { kind: string; state: 'unregistered' | 'not implemented' } | null }));
vi.mock('../../src/shared/protocol/model-roles.js', async (original) => {
  const roles = await original<typeof import('../../src/shared/protocol/model-roles.js')>();
  return { ...roles, launchedModelRoleOf: (kind: string) => kind === shipped.kind?.kind ? null : roles.launchedModelRoleOf(kind),
    get MODEL_ROLE_KINDS_NOT_YET_LAUNCHED() { return shipped.kind?.state === 'not implemented' ? new Set([shipped.kind.kind]) : roles.MODEL_ROLE_KINDS_NOT_YET_LAUNCHED; } };
});
vi.mock('../../config/runtime-execution-defaults.json', async (original) => {
  const { default: defaults } = await original<{ default: { ordinary: Array<{ ruleId: string; taskKinds: string[] }> } }>();
  // A template whose first members belong to other roles, as a later edit of the shipped file could write it.
  const mixed = defaults.ordinary.map((rule) => rule.ruleId !== 'ordinary-production-review' ? rule
    : { ...rule, taskKinds: ['review-reduction', 'explain-selection', 'nobody-registered-this', ...rule.taskKinds] });
  return { default: { ...defaults, get ordinary() { return shipped.mixed ? mixed : defaults.ordinary; } } };
});

const WHOLE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
const LOCAL: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false,
  excludedRanges: [], doubledEllipsisBlockIds: [], tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } };
const PRO = { route: 'opencode-go', model: 'kimi-k3' } as const;
const OTHERS = [['foreground-flash', 'openai-platform', 'gpt-5.6-luna'], ['underlying-pro', 'anthropic-claude', 'claude-opus-5'], ['underlying-flash', 'google-gemini', 'gemini-3.8-flash']] as const;

let roots: ServiceTestRoots, governor: ModelRequestGovernor;
beforeEach(async () => { shipped.mixed = false; shipped.kind = null; roots = await createSeededServiceTestRoots('ai7-role-binding-'); governor = new ModelRequestGovernor(); });
afterEach(async () => { governor.close(); await governor.whenIdle(); await roots.dispose(); });

/** `four` gives each role its own connection; otherwise 前台 Pro's one connection serves them all. `revoked` are the references whose secret is gone. */
async function open(four = false, controls: Record<string, unknown> = {}, answer: CapturedOrdinaryAnswer = readThroughAnswer) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot), revoked = new Set<string>();
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer,
    { secretResolver: { resolve: async (entry: unknown) => [...revoked].some((reference) => JSON.stringify(entry).includes(reference)) ? null : 'synthetic-placeholder' },
      // As the service wires it: the connections as they stand whenever a request is about to leave.
      connectionGuard: (binding: ConfiguredProviderBinding) => frozenConnectionRefusal(store.getModelServiceConnections(), binding), ...controls } as never);
  store.selectMainRoleModel(PRO.route, PRO.model);
  if (four) for (const [roleId, route, modelId] of OTHERS) {
    const saved = store.saveModelServiceConnection(`合成 ${roleId}`, null, 'needs-attention', route);
    store.saveModelServiceConnection(saved.connectionName, saved.credentialReference, 'ready', route);
    if (roleId === 'foreground-flash') store.selectFastRoleModel(route, modelId); else store.selectUnderlyingModel({ roleId, route, modelId });
  }
  // The service's own composition after a settings change: every role's binding as it resolves now.
  const bind = () => {
    const [pro, flash, underlyingPro, underlyingFlash] = (['foreground-pro', 'foreground-flash', 'underlying-pro', 'underlying-flash'] as const).map((role) => store.getConfiguredModelRoleBinding(role));
    const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', pro!, flash!, { pro: underlyingPro!, flash: underlyingFlash! });
    const launch = { operationalScope: 'ordinary-production' as const, policy, live: pro === null ? null : { ...pro!, scope: 'ordinary-production' as const, runBudgetCeiling: 'unset' as const } };
    for (const ledger of [store.baselineAnalysisLedger, store.factualReviewLedger]) ledger.bindLaunch(launch as never);
    return policy;
  };
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const close = async (): Promise<void> => {
    const stopped = driver.dispose(); await capture.owner.dispose(); await stopped;
    try { capture.assertMatched(); store.markCleanShutdown(); } finally { store.close(); }
  };
  return { store, capture, driver, bind, close, revoked, pro: store.getConfiguredModelRoleBinding('foreground-pro')! };
}
type Session = Awaited<ReturnType<typeof open>>;

/** 全面审阅 as the workbench is offered it for a new Book, with the search its 事实核查 needs. */
async function comprehensive(session: Session) {
  session.store.saveSearchBackendCredential('search-tinyfish', null, 'ready'); session.store.selectSearchBackend('search-tinyfish');
  const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
  return { bookId, start: await comprehensiveOffer(session.store, bookId, LOCAL) };
}
const single = (bookId: string) => ({ bookId, clientCommandId: randomUUID(), categoryIds: ['read-through'], scope: WHOLE });
type Input = ReturnType<typeof single>;
const preview = (session: Session, { bookId, ...input }: Input) => session.store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input } }, session.bind());

/** What each model-backed member froze: its kind and its whole binding, as the Run's own records hold them. */
function frozen(): Array<{ kind: string } & Omit<ConfiguredProviderBinding, 'credentialSlot'>> {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    return db.prepare(`SELECT t.kind, p.canonical_json plan FROM analysis_plan_records p JOIN analysis_task_intents t ON t.task_intent_id = p.task_intent_id
      WHERE p.component = 'provider-resolution-plan' ORDER BY t.kind`).all().map((row) => {
      const { executionRoute, remoteBinding } = JSON.parse(String(row.plan)) as { executionRoute: { kind: string; endpoint: string; model: string; }; remoteBinding: { credentialReference: string } };
      return { kind: String(row.kind), route: executionRoute.kind, endpoint: executionRoute.endpoint, model: executionRoute.model, credentialReference: remoteBinding.credentialReference };
    });
  } finally { db.close(); }
}

/** Every request left for the one recipient, under its model. The transport itself refuses any other endpoint. */
const sentModels = (session: Session) => [...new Set(session.capture.wireRequests.map((request) => request.model))];
const run = (session: Session, bookId: string, reviewRunId: string) => session.store.inspectReviewWorkspace(bookId, reviewRunId).run!;

it.each([['one connection', false], ['four connections', true]] as const)('previews, freezes and sends every scan and the read-through to 前台 Pro with %s', async (_name, four) => {
  const session = await open(four);
  try {
    const { bookId, start } = await comprehensive(session), policy = session.bind();
    // The start names the receipt of the very plan read here, as the workbench does; the service compares it, and a plan records nothing.
    const input = previewed(session.store, policy, bookId, start);
    expect(preview(session, input as never).send).toContain(`发往 OpenCode Go · ${PRO.model}`);
    expect([frozen(), session.capture.requests]).toEqual([[], []]);
    // Lost after the plan: the same start sends and records nothing. Back under the key saved now, it needs the plan read again.
    session.store.setModelServiceCredentialState(session.pro.credentialReference, 'needs-attention');
    expect(() => session.store.launchReviewRun(input, session.bind())).toThrow(expect.objectContaining({ code: 'MODEL_CONNECTION_NEEDS_ATTENTION' }) as Error);
    session.store.setModelServiceCredentialState(session.pro.credentialReference, 'ready');
    expect(() => session.store.launchReviewRun(input, session.bind())).toThrow(expect.objectContaining({ code: 'REVIEW_PREVIEW_CHANGED' }) as Error);
    expect([frozen(), session.capture.requests]).toEqual([[], []]);
    const { reviewRunId } = session.store.launchReviewRun(previewed(session.store, session.bind(), bookId, start), session.bind()).projection.run!;
    const { reasoningEffort: _effort, credentialSlot: _slot, ...pro } = session.pro, members = frozen();
    expect(members.map((member) => member.kind)).toEqual(['editorial-review/plot-consistency', 'editorial-review/read-through', 'editorial-review/run-synthesis',
      'editorial-review/style-and-format', 'editorial-review/typos-and-usage', 'factual-review']);
    for (const { kind, ...binding } of members) expect(binding, kind).toEqual(pro);
    await session.driver.drive(reviewRunId);
    expect(sentModels(session)).toEqual([PRO.model]);
    expect(run(session, bookId, reviewRunId).categories.find((category) => category.categoryId === 'read-through')!.state).toBe('settled');
  } finally { await session.close(); }
});

it('prepares and sends the read-through to 前台 Pro although its rule template starts with members of other roles', async () => {
  shipped.mixed = true;
  const session = await open(true);
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), policy = session.bind();
    let work = session.store.createReviewRunPreparationWork(bookId, ['read-through'], WHOLE, policy);
    while (!work.done) work = session.store.advanceReviewRunPreparationWork(work.workId!);
    const prepared = work.projection!.run!;
    session.store.authorizeReviewRun(bookId, prepared.reviewRunId, prepared.categories.map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
    await session.driver.drive(prepared.reviewRunId);
    expect([run(session, bookId, prepared.reviewRunId).categories[0]!.state, sentModels(session)]).toEqual(['settled', [PRO.model]]);
  } finally { await session.close(); }
});

it('refuses a failed 前台 Pro choice by name, sends to no other ready connection, keeps the local check, and starts once the choice is usable', async () => {
  const session = await open(true);
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    session.store.setModelServiceCredentialState(session.pro.credentialReference, 'needs-attention');
    const refused = expect.objectContaining({ code: 'MODEL_CONNECTION_NEEDS_ATTENTION', message: expect.stringContaining('没有改用其他模型') as string }) as unknown;
    expect(() => preview(session, single(bookId))).toThrow(refused as Error);
    expect(() => session.store.launchReviewRun(single(bookId), session.bind())).toThrow(refused as Error);
    expect([frozen(), session.capture.requests]).toEqual([[], []]);
    const local = session.store.createReviewRunPreparationWork(bookId, ['local-text-check'], WHOLE, session.bind(), null, [], null, null, null, LOCAL);
    expect(local.projection!.run!.categories.map((category) => category.categoryId)).toEqual(['local-text-check']);
    session.store.setModelServiceCredentialState(session.pro.credentialReference, 'ready');
    const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
    await session.driver.drive(reviewRunId);
    expect([run(session, bookId, reviewRunId).categories[0]!.state, sentModels(session)]).toEqual(['settled', [PRO.model]]);
  } finally { await session.close(); }
});

it('sends nothing once the frozen credential is withdrawn, and never moves the Run to the connection chosen since', async () => {
  const session = await open(true);
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
    session.store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    session.revoked.add(session.pro.credentialReference);
    session.bind();
    await session.driver.drive(reviewRunId);
    expect(run(session, bookId, reviewRunId).categories[0]).toMatchObject({ state: 'failed', detail: expect.stringContaining('EXECUTION_CREDENTIAL_ABSENT') as string });
    expect(session.capture.requests).toEqual([]);
    // Given back, a new start is needed for the same recipient; the choice is made by name, not inferred from the failure.
    session.revoked.clear();
    session.store.selectMainRoleModel(PRO.route, PRO.model);
    const again = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
    await session.driver.drive(again.reviewRunId);
    expect([run(session, bookId, again.reviewRunId).categories[0]!.state, sentModels(session)]).toEqual(['settled', [PRO.model]]);
  } finally { await session.close(); }
});

it('keeps a started Run on its frozen recipient after the role choice changes', async () => {
  const session = await open(true);
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
    session.store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    expect(preview(session, single(bookId)).send).toContain('发往 OpenAI 官方');
    await session.driver.drive(reviewRunId);
    expect(sentModels(session)).toEqual([PRO.model]);
  } finally { await session.close(); }
});

it('asks about an original finding on the connection, model and 思考强度 that raised it, after every one of them was chosen anew', async () => {
  const session = await open(true);
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    seedModelEfforts(session.store, PRO.route, { [PRO.model]: ['low', 'high'] });
    session.store.selectMainRoleModel(PRO.route, PRO.model, 'high');
    const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
    await session.driver.drive(reviewRunId);
    expect(session.capture.wireRequests.every((request) => request.reasoning_effort === 'high')).toBe(true);
    session.store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    const asked: ConfiguredProviderBinding[] = [];
    await session.store.findingDialogue.follow({ reviewRunId, findingId: run(session, bookId, reviewRunId).findings[0]!.findingId, question: '为什么这样判断？', basedOnRevisionId: null, clientCommandId: randomUUID() },
      async (binding, _message, beforeSend) => { beforeSend(); asked.push(binding); return { kind: 'failed', outcomeUnknown: false, code: 'SYNTHETIC', message: '' } as never; });
    expect(asked).toEqual([{ ...session.pro, reasoningEffort: 'high' }]);
  } finally { await session.close(); }
});

it('sends nothing when the rule at dispatch names another recipient than the frozen one', async () => {
  const session = await open(true, { productionPolicyFor: (frozenBinding: ConfiguredProviderBinding) =>
    resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', { ...frozenBinding, model: 'deepseek-v4.1-flash' }) });
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
    await session.driver.drive(reviewRunId);
    expect(run(session, bookId, reviewRunId).categories[0]).toMatchObject({ state: 'failed', detail: expect.stringContaining('EXECUTION_KIND_NOT_ADMITTED') as string });
    expect(session.capture.requests).toEqual([]);
  } finally { await session.close(); }
});

/** What can happen to the one connection a started Run froze. */
const LOST = {
  MODEL_CONNECTION_NEEDS_ATTENTION: (session: Session) => { session.store.setModelServiceCredentialState(session.pro.credentialReference, 'needs-attention'); },
  MODEL_CONNECTION_CREDENTIAL_MISSING: (session: Session) => { session.store.setModelServiceCredentialState(session.pro.credentialReference, 'missing'); },
  MODEL_CONNECTION_REMOVED: () => {
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
    try { db.exec('PRAGMA foreign_keys = ON'); db.prepare("DELETE FROM model_service_connections WHERE provider_id = ?").run(PRO.route); } finally { db.close(); }
  },
} as const;
const lost = Object.entries(LOST) as Array<[keyof typeof LOST, (session: Session) => void]>;
const unusable = LOST.MODEL_CONNECTION_NEEDS_ATTENTION;
const sentSteps = (session: Session) => session.capture.requests.map((request) => `${request.stage}/${request.unitOrdinal}`);
const WINDOWS = [1, 2, 3, 4, 5].map((ordinal) => `units/${ordinal}`);

/** One read-through, started under 前台 Pro on its own connection beside three other ready ones. */
async function started(controls: Record<string, unknown> = {}, answer?: CapturedOrdinaryAnswer) {
  const session = await open(true, controls, answer);
  const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
  const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
  return { session, bookId, reviewRunId, category: () => run(session, bookId, reviewRunId).categories[0]! };
}
/** With the same connection usable again, a new start reads the Book to its end on the same recipient. */
async function startsAgain(session: Session, bookId: string) {
  session.store.setModelServiceCredentialState(session.pro.credentialReference, 'ready');
  const { reviewRunId } = session.store.launchReviewRun(single(bookId), session.bind()).projection.run!;
  await session.driver.drive(reviewRunId);
  expect([run(session, bookId, reviewRunId).categories[0]!.state, sentModels(session)]).toEqual(['settled', [PRO.model]]);
}

it.each(lost)('blocks a start by name when its frozen connection was lost before the first request (%s)', async (code, lose) => {
  const { session, reviewRunId, category } = await started();
  try {
    lose(session);
    await session.driver.drive(reviewRunId);
    expect(category()).toMatchObject({ state: 'failed', detail: expect.stringContaining(code) as string });
    expect(category().detail).toContain('没有改用其他模型');
    expect(session.capture.requests).toEqual([]);
  } finally { await session.close(); }
});

it.each(lost)('stops between windows once the frozen connection is lost, and keeps the windows it read (%s)', async (_code, lose) => {
  let session!: Session, once = true;
  const open = await started({ transportHold: async (request: { unitOrdinal: number | null }) => { if (once && request.unitOrdinal === 3) { once = false; lose(session); } } });
  ({ session } = open);
  try {
    await session.driver.drive(open.reviewRunId);
    // The three windows already out are answered and kept; the other two never leave.
    expect(sentSteps(session)).toEqual(WINDOWS.slice(0, 3));
    expect(open.category()).toMatchObject({ state: 'interrupted', detail: expect.stringMatching(/没有改用其他模型.*已完成的单元保留.*3\/5 单元/u) as string });
    if (_code !== 'MODEL_CONNECTION_REMOVED') await startsAgain(session, open.bookId);
  } finally { await session.close(); }
});

it('sends no further tool round trip, search or page once the connection is lost in the middle of one', async () => {
  let session!: Session;
  const open = await started({}, (request, message, toolResults = []) => {
    if (request.stage === 'cross-unit-reduction') unusable(session);
    return readThroughAnswer(request, message, toolResults);
  });
  ({ session } = open);
  try {
    await session.driver.drive(open.reviewRunId);
    expect(sentSteps(session)).toEqual([...WINDOWS, 'cross-unit-reduction/null']);
    expect(open.category()).toMatchObject({ state: 'interrupted', detail: expect.stringContaining('5/5 单元') as string });
  } finally { await session.close(); }
});

it('leaves a search the model asked for unsent when the connection was lost before it', async () => {
  let lose = false, session!: Session;
  const answers: string[] = [];
  session = await open(true, {}, (_request, _message, toolResults = []) => {
    answers.push(...toolResults);
    if (toolResults.length > 0) return { kind: 'adapter-failure', code: 'SYNTHETIC', message: 'ended', status: 400 };
    if (lose) unusable(session);
    return { kind: 'tool-calls', calls: [{ name: 'web_search', arguments: { query: '民国二十年' } }], usage: { inputTokens: 10, outputTokens: 5 } };
  });
  try {
    session.store.saveSearchBackendCredential('search-tinyfish', null, 'ready'); session.store.selectSearchBackend('search-tinyfish');
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    lose = true;
    const { reviewRunId } = session.store.launchReviewRun({ ...single(bookId), categoryIds: ['academic-integrity'] }, session.bind()).projection.run!;
    await session.driver.drive(reviewRunId);
    // Closing the session refuses any request the transport saw for another address, a search included.
    expect(sentSteps(session)).toEqual(expect.arrayContaining(['units/1']));
    expect(answers).toEqual([]);
    expect(run(session, bookId, reviewRunId).categories[0]).toMatchObject({ state: 'interrupted', detail: expect.stringContaining('没有改用其他模型') as string });
  } finally { await session.close(); }
});

it('sends nothing when the connection is lost while its secret is being read', async () => {
  let session!: Session, reads = 0;
  const open = await started({ secretResolver: { resolve: async () => { if (++reads > 1) unusable(session); return 'synthetic-placeholder'; } } });
  ({ session } = open);
  try {
    await session.driver.drive(open.reviewRunId);
    expect([reads > 1, sentSteps(session), open.category().state]).toEqual([true, [], 'interrupted']);
  } finally { await session.close(); }
});

it('does not retry a failed attempt once the connection is lost', async () => {
  let session!: Session;
  const open = await started({}, () => { unusable(session); return { kind: 'adapter-failure', code: 'SYNTHETIC', message: 'busy', status: 503 }; });
  ({ session } = open);
  try {
    await session.driver.drive(open.reviewRunId);
    expect(session.capture.requests.every((request) => request.attemptIndex === 1)).toBe(true);
    expect(open.category().state).toBe('interrupted');
  } finally { await session.close(); }
});

it('stops by name when the secret itself disappears in the middle of a Run', async () => {
  let session!: Session;
  const open = await started({}, (request, message, toolResults = []) => { session.revoked.add(session.pro.credentialReference); return readThroughAnswer(request, message, toolResults); });
  ({ session } = open);
  try {
    await session.driver.drive(open.reviewRunId);
    expect(sentSteps(session).every((step) => WINDOWS.slice(0, 3).includes(step))).toBe(true);
    expect(open.category()).toMatchObject({ state: 'interrupted', detail: expect.stringContaining('没有可用的密钥') as string });
    session.revoked.clear();
  } finally { await session.close(); }
});

it.each([['marked 需处理', unusable], ['without its secret', (session: Session) => { session.revoked.add(session.pro.credentialReference); }]] as const)(
  'continues a paused Run by sending nothing while its connection is %s, and turns what it read into a result', async (_name, lose) => {
    let release!: () => void, reached!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; }), arrived = new Promise<void>((resolve) => { reached = resolve; });
    const { session, bookId, reviewRunId, category } = await started({ transportHold: async (request: { stage: string }) => { if (request.stage === 'cross-unit-reduction') { reached(); await held; } } });
    try {
      const driving = session.driver.drive(reviewRunId);
      await arrived;
      const control = session.store.requestTaskRunControl({ bookId, kind: 'review-run', ref: reviewRunId, action: 'pause' });
      session.capture.owner.pauseRun(control.runRecordId!, control.ledger);
      release(); await driving;
      const before = session.capture.requests.length;
      expect(control.ledger.currentRunState(control.runRecordId!)).toBe('paused');
      lose(session);
      await session.driver.continue(reviewRunId);
      expect(session.capture.requests).toHaveLength(before);
      expect(category()).toMatchObject({ state: 'interrupted', detail: expect.stringMatching(/没有改用其他模型.*5\/5 单元/u) as string });
      session.revoked.clear();
      await startsAgain(session, bookId);
    } finally { release(); await session.close(); }
  });

it('leaves a paused analysis paused while its connection is lost, and continues it there once the connection is back', async () => {
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; }), arrived = new Promise<void>((resolve) => { reached = resolve; });
  const session = await open(true, { transportHold: async () => { reached(); await held; } }, () => ({ kind: 'adapter-failure', code: 'SYNTHETIC', message: 'unread', status: 400 }));
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), owner = session.capture.owner;
    const { runRecordId, ledger } = session.store.launchBaselineAnalysis({ bookId, clientCommandId: randomUUID(), goal: BASELINE_ANALYSIS_TASK_GOAL, update: null }, session.bind());
    owner.admitAndDispatch(runRecordId, ledger);
    await arrived;
    session.store.requestBaselineAnalysisPause(bookId, ledger.inspect(bookId).taskIntent!.taskIntentId);
    owner.pauseRun(runRecordId, ledger);
    release(); await owner.whenDone(runRecordId);
    const before = session.capture.requests.length;
    expect(ledger.currentRunState(runRecordId)).toBe('paused');
    unusable(session);
    expect(() => owner.admitAndDispatch(runRecordId, ledger, { resume: true })).toThrow(expect.objectContaining({ code: 'MODEL_CONNECTION_NEEDS_ATTENTION' }) as Error);
    expect([ledger.currentRunState(runRecordId), session.capture.requests.length]).toEqual(['paused', before]);
    session.store.setModelServiceCredentialState(session.pro.credentialReference, 'ready');
    owner.admitAndDispatch(runRecordId, ledger, { resume: true });
    await owner.whenDone(runRecordId);
    expect(session.capture.requests.length).toBeGreaterThan(before);
    expect(sentModels(session)).toEqual([PRO.model]);
  } finally { release(); await session.close(); }
});

it.each([['unregistered', '还没有登记由哪个模型负责'], ['not implemented', '发送尚未实现']] as const)('refuses an %s member by name on the launch itself, and sends nothing', async (state, reason) => {
  const session = await open(true);
  try {
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    shipped.kind = { kind: 'editorial-review/read-through', state };
    const refused = expect.objectContaining({ code: 'REVIEW_CATEGORY_UNAVAILABLE', message: expect.stringContaining(reason) as string }) as unknown;
    expect(() => preview(session, single(bookId))).toThrow(refused as Error);
    expect(() => session.store.launchReviewRun(single(bookId), session.bind())).toThrow(refused as Error);
    expect([frozen(), session.capture.requests]).toEqual([[], []]);
    shipped.kind = null;
    await startsAgain(session, bookId);
  } finally { await session.close(); }
});

it('reads a connection that is ready and serves the frozen recipient as usable, and names every other case', async () => {
  const session = await open(true);
  try {
    const connections = () => session.store.getModelServiceConnections(), code = (binding: ConfiguredProviderBinding) => frozenConnectionRefusal(connections(), binding)?.code ?? null;
    expect(code(session.pro)).toBeNull();
    // Another choice for the role changes neither the connection nor what the Run froze.
    session.store.selectMainRoleModel(PRO.route, 'deepseek-v4.1-flash');
    expect(code(session.pro)).toBeNull();
    for (const changed of [{ endpoint: 'https://example.invalid/v1' }, { route: 'openai-platform' }, { credentialSlot: 'openai-platform' }, { model: 'gpt-5.6-luna' }]) {
      expect(code({ ...session.pro, ...changed }), JSON.stringify(changed)).toBe('MODEL_CONNECTION_RECIPIENT_CHANGED');
    }
    expect(code({ ...session.pro, credentialReference: randomUUID() })).toBe('MODEL_CONNECTION_REMOVED');
    expect(await session.capture.owner.liveCredentialReadiness(session.pro)).toBe('present');
    unusable(session);
    // A Run waiting for its connection reads this and goes on waiting.
    expect(await session.capture.owner.liveCredentialReadiness(session.pro)).toBe('missing');
  } finally { await session.close(); }
});
