import { installMiniDom } from '../support/mini-dom.js';
import { registerRendererHandlers } from '../../src/main/application.js';
import { ServiceCallError } from '../../src/main/service-client.js';
import { IPC_CHANNELS, type RendererCallResult, type ScopedAiEditProjection } from '../../src/shared/protocol.js';
import { openScopedAiEditComposer } from '../../src/renderer/scoped-ai-edit.js';
import { modelServiceSettingsProjection } from '../../src/main/model-service-settings-projection.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { preferenceDefaults, type PreferenceValues } from '../../src/shared/preferences.js';
import type { StartScopedAiEditInput } from '../../src/shared/protocol.js';
import type { RuntimeExecutionConfig } from '../../src/shared/runtime-execution-config.js';
import { seedModelEfforts } from '../support/model-effort-catalogue.js';
import { writeModelRoleChoice } from '../../src/service/model-service-connections.js';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SCOPED_EDIT_AUTHORED_ANSWER, scopedEditJourneyInput } from '../support/scoped-edit.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, sha256Hex } from '../../src/service/analysis/canonical.js';
import { SAMPLE1_SOURCE_DIGEST } from '../../src/service/analysis/baseline-analysis-store.js';
import { ADR_0091_PUBLIC_SAMPLEBOOKS } from '../../src/shared/public-samplebooks.js';
import { FastRoleExecutionOwner, productionFastRoleRoutes, fastRoleLiveRoutes, fastRoleRouteRefusal, type FastRoleLiveRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { FastRoleRequests, fastInteractionRoutes, polishWordsOf, regenerationRegionOf } from '../../src/service/fast-role/fast-role-suggestions.js';
import { EDITORIAL_POLISH_PROMPT_CONTRACT, buildEditorialPolishMessage } from '../../src/service/fast-role/polish-contract.js';
import { CONFLICT_REGENERATE_PROMPT_CONTRACT, buildConflictRegenerateMessage } from '../../src/service/fast-role/conflict-regenerate-contract.js';
import { modelServiceChannels, ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { modelRequestNotSent, OPENCODE_GO_ROUTE_PROFILE } from '../../src/service/provider/deepseek-adapter.js';
import { proxyAwareFetch } from '../../src/service/provider/proxy-setting.js';
import { OPENCODE_GO_MODEL } from '../../src/service/provider/egress-gate.js';
import { PROVIDER_LEDGER_FILE, isItemLine, type ProviderLedgerLine } from '../../src/service/provider/provider-result-cache.js';
import { EditorialStore } from '../../src/service/store.js';
import type { DevelopmentValidationIntent, FastInteractionRequestProjection, LaunchPolicyProjection } from '../../src/shared/protocol.js';
import { MODEL_ROUTE_NOT_SERVED_REASON } from '../../src/shared/protocol.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { importSample1Book, requireExactSample1 } from '../support/sample1-baseline.js';
import { loadModelFixture } from '../../src/service/provider/model-fixture.js';
import {
  AUTHORED_POLISH_ANSWER,
  AUTHORED_REGENERATION,
  AUTHORED_REGENERATION_ANSWER,
  conflictOf,
  conflictUnitIndex,
  constructSample1Conflict,
  polishSelectionOf,
  typoBlock,
  type Sample1Book,
} from '../support/fast-role.js';

// The main process's own handlers, registered by the application itself; only Electron is absent (as document-import-bridge.test.ts).
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({
  app: {}, BrowserWindow: {}, dialog: {}, Menu: {}, Notification: {}, session: {}, shell: {}, nativeTheme: { on() {}, removeListener() {} },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler), on() {}, removeListener() {}, removeHandler: (channel: string) => handlers.delete(channel) },
}));

// One explicit model-request capability per test application.
// Registered first: the stack-ordered final hook runs after existing consumer teardown.
let requestGovernor: ModelRequestGovernor;
beforeEach(() => { requestGovernor = new ModelRequestGovernor(); });
afterEach(async () => { requestGovernor.close(); await requestGovernor.whenIdle(); });

// Service-integration suite (L2) for 润色这段 and 基于当前稿件重新生成建议 on the live route (Issue #842; ADR 0089; ADR 0067):
// the real store, PrimaryAgentHarness composition, Egress Gate, Credential Broker, Provider Test Ledger and Result Cache, under
// the selected developer-live Provider Processing v11 (Issue #841) and its two Fast Interaction Role rules.
// Only the transport is a stub, so no socket is opened and no credential value beyond a local placeholder exists.

const VALIDATION: DevelopmentValidationIntent = { family: 'fast-interaction-suggestions', case: 'sample1-selected-sentence', delta: null };

interface StubCall {
  readonly url: string;
  readonly body: string;
}

/** A transport that answers every request with `answer`; `unknown` accepts a request and never returns its answer whole. */
function stubTransport(calls: StubCall[], answer: (body: string) => string, options: { unknown?: boolean } = {}): typeof fetch {
  const transport = async (url: string, init: { body: string }) => {
    calls.push({ url, body: init.body });
    if (options.unknown === true) return { status: 200, json: async () => { throw new Error('connection closed mid-answer'); } };
    return {
      status: 200,
      json: async () => ({
        model: OPENCODE_GO_MODEL,
        choices: [{ message: { content: answer(init.body) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 260, completion_tokens: 70 },
      }),
    };
  };
  return transport as unknown as typeof fetch;
}

let roots: ServiceTestRoots;
let cacheRoot: string;
let livePolicy: LaunchPolicyProjection;
let store: EditorialStore;
let book: Sample1Book;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-fast-role-live-');
  await requireExactSample1(roots.codeRoot);
  cacheRoot = await mkdtemp(join(tmpdir(), 'ai7-fast-role-cache-'));
  const verified = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'developer-live');
  expect(verified.integrityState).toBe('verified');
  livePolicy = verified;
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  book = await importSample1Book(store, roots.codeRoot, '实时润色');
});

afterEach(async () => {
  try { store.close(); } catch { /* closed by its test */ }
  await roots.dispose();
  await rm(cacheRoot, { recursive: true, force: true });
});

function live(nativeFetch: typeof fetch, options: { validation?: DevelopmentValidationIntent | null; credential?: string | null; policy?: LaunchPolicyProjection } = {}): FastRoleLiveRoutes {
  const validation = options.validation === undefined ? VALIDATION : options.validation;
  const credential = options.credential === undefined ? 'placeholder-development-key' : options.credential;
  return fastRoleLiveRoutes(
    { launch: { runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 500_000 }, providerCacheRoot: cacheRoot, validation }, nativeFetch },
    options.policy ?? livePolicy,
    { resolve: async () => credential },
  );
}

function requests(routes: FastRoleLiveRoutes): FastRoleRequests {
  return new FastRoleRequests(new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: routes }), store);
}

async function ledgerLines(): Promise<ProviderLedgerLine[]> {
  const raw = await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8').catch(() => '');
  return raw.split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line) as ProviderLedgerLine).filter(isItemLine);
}

async function settled(fast: FastRoleRequests, requestId: string): Promise<FastInteractionRequestProjection> {
  await fast.settled();
  return fast.inspect(book.bookId, requestId);
}

describe('the fast-role routes under developer-live', () => {
  it('runs the retained Fast fixture under lightweight v1 without dialogue history', async () => {
    const fixture = await loadModelFixture(join(roots.codeRoot, 'tests/fixtures/model'), 'sample1-polish-authored');
    expect(store.localFixtureRuntime()).toBeNull();
    const owner = new FastRoleExecutionOwner({ requestGovernor, fixture, live: null, localFixtureRuntime: () => store.localFixtureRuntime() });
    const fast = new FastRoleRequests(owner, store);
    try {
      const started = fast.polish(book.bookId, { selection: polishSelectionOf(store, book) });
      const result = await settled(fast, started.taskId);
      expect(result.kind === 'editorial-polish' && result.polish).toMatchObject({ state: 'suggested', outcomeUnknown: false });
      expect(store.inspectUsage({ range: 'all', groupBy: 'book' }).totals).toMatchObject({ inputTokens: 0, outputTokens: 0 });
      expect(store.inspectGlobalAgent().history).toEqual([]);
    } finally { await owner.dispose(); }
  });
  it('admits each kind only under its own rule, and refuses a Book outside the admitted SampleBooks before anything is sent', async () => {
    const calls: StubCall[] = [];
    const admitted = live(stubTransport(calls, () => AUTHORED_POLISH_ANSWER));
    expect(admitted.routes['editorial-polish']!.ruleId).toBe('developer-live-public-samplebook-editorial-polish');
    expect(admitted.routes['conflict-regenerate']!.ruleId).toBe('developer-live-public-samplebook-conflict-regenerate');
    expect(fastRoleRouteRefusal({ fixture: null, live: admitted }, 'editorial-polish', SAMPLE1_SOURCE_DIGEST)).toBeNull();
    // The four ADR 0091 Public SampleBooks are admitted exactly as sample1 is, for both kinds (Issue #990).
    for (const book of ADR_0091_PUBLIC_SAMPLEBOOKS) {
      expect(fastRoleRouteRefusal({ fixture: null, live: admitted }, 'editorial-polish', book.sha256), book.path).toBeNull();
      expect(fastRoleRouteRefusal({ fixture: null, live: admitted }, 'conflict-regenerate', book.sha256), book.path).toBeNull();
    }
    expect(fastRoleRouteRefusal({ fixture: null, live: admitted }, 'editorial-polish', '0'.repeat(64)))
      .toBe('当前运行范围未允许润色这段：这本书不在开发者实时可发送的公开样书范围内。');
    // A policy that names neither kind — v10's rules, here — refuses both with the route-aware reason.
    const withoutFastRules = livePolicy.providerProcessing.admittedRules.filter((rule) => !rule.taskKinds.some((kind) => kind === 'editorial-polish' || kind === 'conflict-regenerate'));
    const unadmitted = live(stubTransport(calls, () => AUTHORED_POLISH_ANSWER), {
      policy: { ...livePolicy, providerProcessing: { ...livePolicy.providerProcessing, admittedRules: withoutFastRules } },
    });
    const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: unadmitted });
    expect(fastInteractionRoutes(owner, book.bookId)).toEqual({
      bookId: book.bookId,
      editorialPolish: { available: false, reason: '当前运行范围未允许润色这段：选定的模型处理规则没有准许它使用实时模型。' },
      conflictRegenerate: { available: false, reason: '当前运行范围未允许重新生成建议：选定的模型处理规则没有准许它使用实时模型。' },
    });
    expect(() => new FastRoleRequests(owner, store).polish(book.bookId, { selection: polishSelectionOf(store, book) })).toThrow(/选定的模型处理规则没有准许它使用实时模型/u);
    expect(calls).toHaveLength(0);
    expect(await ledgerLines()).toHaveLength(0);
  });
});

describe('润色这段 on the live route (provider-free)', () => {
  it('salvages complete suggestions from a length-limited reply and retains usage (#1311)', async () => {
    const transport = (async () => ({ status: 201, json: async () => ({
      choices: [{ message: { content: AUTHORED_POLISH_ANSWER.slice(0, -2) + ',{"original":' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 260, completion_tokens: 70 },
    }) })) as unknown as typeof fetch;
    const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: live(transport) });
    const fast = new FastRoleRequests(owner, store);
    try {
      const result = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
      expect(result.kind === 'editorial-polish' && result.polish).toMatchObject({ state: 'suggested' });
      expect((await ledgerLines())[0]).toMatchObject({ outcome: 'transmitted', status: 201, usage: { inputTokens: 260, outputTokens: 70 } });
    } finally { await owner.dispose(); }
  });
  it('sends the one bounded message under its rule once, files it as S30, and places the anchored suggestions', async () => {
    const calls: StubCall[] = [];
    const fast = requests(live(stubTransport(calls, () => AUTHORED_POLISH_ANSWER)));
    const selection = polishSelectionOf(store, book);
    const started = fast.polish(book.bookId, { selection });
    const read = await settled(fast, started.taskId);
    expect(read.kind === 'editorial-polish' && read.polish).toMatchObject({ state: 'suggested', outcomeUnknown: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(OPENCODE_GO_ROUTE_PROFILE.endpoint);
    const body = JSON.parse(calls[0]!.body) as { model: string; tools?: unknown; messages: Array<{ role: string; content: string }> };
    expect(body.model).toBe(OPENCODE_GO_MODEL);
    // #893 rev 8: the selected v18 rule admits targeted retrieval, yet 润色's frozen contract says 不调用任何工具, so no tool is registered.
    expect(livePolicy.providerProcessing.admittedRules.find((rule) => rule.taskKinds.includes('editorial-polish'))!.localTools.targetedRetrieval.allowed).toBe(true);
    expect(body.tools).toBeUndefined();
    // Exactly the frozen contract and the one message: the selection and its paragraph's bounded window, nothing else of the Book.
    const words = polishWordsOf(typoBlock(store, book).block.text, selection.fromGrapheme, selection.toGrapheme);
    expect(sha256Hex(canonicalJson(body.messages))).toBe(sha256Hex(canonicalJson([
      { role: 'system', content: EDITORIAL_POLISH_PROMPT_CONTRACT.systemPrompt },
      { role: 'user', content: buildEditorialPolishMessage({ before: words.before, selection: words.text, after: words.after }) },
    ])));
    const lines = await ledgerLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ itemId: 'S30/editorial-polish/1', purpose: 'editorial-polish', outcome: 'transmitted', status: 200, model: OPENCODE_GO_MODEL });
    expect(lines[0]!.taskPromptContractDigest).toBe(lines[0]!.promptContractDigest);
    expect(lines[0]!.validation).toMatchObject({ family: VALIDATION.family, case: VALIDATION.case, step: 'editorial-polish/ask', decision: 'first-capture' });
    // The ledger records identities and counts, never content.
    expect(JSON.stringify(lines).includes(selection.selectedText)).toBe(false);
  });

  it('replays the identical request under the same validation and asks again as business', async () => {
    const devCalls: StubCall[] = [];
    const fast = requests(live(stubTransport(devCalls, () => AUTHORED_POLISH_ANSWER)));
    await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    const again = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(again.kind === 'editorial-polish' && again.polish.state).toBe('suggested');
    expect(devCalls).toHaveLength(1);
    expect((await ledgerLines()).map((line) => [line.itemId, line.outcome, line.validation?.decision])).toEqual([
      ['S30/editorial-polish/1', 'transmitted', 'first-capture'],
      ['S30/editorial-polish/2', 'replayed', 'exact-replay'],
    ]);
    const before = await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8');
    const businessCalls: StubCall[] = [];
    const business = requests(live(stubTransport(businessCalls, () => AUTHORED_POLISH_ANSWER), { validation: null }));
    await settled(business, business.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(businessCalls).toHaveLength(1);
    expect(await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8')).toBe(before);
  });

  it('holds a request whose answer never came back whole as outcome-unknown and never sends it again on its own', async () => {
    const calls: StubCall[] = [];
    const fast = requests(live(stubTransport(calls, () => AUTHORED_POLISH_ANSWER, { unknown: true })));
    const first = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(first.kind === 'editorial-polish' && first.polish).toMatchObject({ state: 'failed', outcomeUnknown: true, markIds: [] });
    const second = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(second.kind === 'editorial-polish' && second.polish).toMatchObject({ state: 'failed', outcomeUnknown: true });
    expect(calls).toHaveLength(1);
    expect((await ledgerLines()).map((line) => [line.outcome, line.classification ?? null])).toEqual([['failed', 'outcome-unknown'], ['refused', null]]);
  });

  it.each(['MODEL_SERVICE_UNREACHABLE', 'AI7_PROXY_UNREACHABLE'])('keeps %s out of the unknown-outcome polish state (#1305)', async (code) => {
    const transport = code === 'MODEL_SERVICE_UNREACHABLE'
      ? proxyAwareFetch(globalThis.fetch, async () => ({ mode: 'direct' }), undefined, undefined,
        (_options, callback) => callback(new Error('observed connector failure'), null))
      : async (_url: unknown, init?: RequestInit) => { throw modelRequestNotSent(init!, Object.assign(new Error('proxy refused'), { code })); };
    const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: live(transport, { validation: null }) });
    const fast = new FastRoleRequests(owner, store);
    try {
      const result = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
      expect(result.kind === 'editorial-polish' && result.polish).toMatchObject({ state: 'failed', outcomeUnknown: false, markIds: [],
        label: expect.stringContaining(code === 'MODEL_SERVICE_UNREACHABLE' ? '模型服务不可达' : '代理不可达') });
    } finally { await owner.dispose(); }
  });

  it('sends nothing when the credential is absent', async () => {
    const calls: StubCall[] = [];
    const fast = requests(live(stubTransport(calls, () => AUTHORED_POLISH_ANSWER), { credential: null }));
    const read = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(read.kind === 'editorial-polish' && read.polish).toMatchObject({ state: 'failed', outcomeUnknown: false });
    expect(calls).toHaveLength(0);
    expect(await ledgerLines()).toHaveLength(0);
  });
});

describe('基于当前稿件重新生成建议 on the live route (provider-free)', () => {
  it('replays S22 validation and sends fresh business requests without recording them as tests', async () => {
    const { markId } = constructSample1Conflict(store, book);
    const conflict = conflictOf(store, book, markId);
    const input = { manuscriptId: book.manuscriptId, branchId: book.branchId, markId, basisDigest: conflict.basisDigest, unitIndex: conflictUnitIndex(conflict) };
    const calls: StubCall[] = [];
    const fast = requests(live(stubTransport(calls, () => AUTHORED_REGENERATION_ANSWER)));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await settled(fast, fast.regenerate(input).requestId);
      expect(result.kind === 'conflict-regenerate' && result.regeneration.outcome).toBe('drafted');
    }
    expect(calls).toHaveLength(1);
    expect((await ledgerLines()).map((line) => [line.itemId, line.outcome, line.validation?.decision])).toEqual([
      ['S22/conflict-regenerate/1', 'transmitted', 'first-capture'],
      ['S22/conflict-regenerate/2', 'replayed', 'exact-replay'],
    ]);
    const before = await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8');
    const businessCalls: StubCall[] = [];
    const business = requests(live(stubTransport(businessCalls, () => AUTHORED_REGENERATION_ANSWER), { validation: null }));
    await settled(business, business.regenerate(input).requestId);
    expect(businessCalls).toHaveLength(1);
    expect(await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8')).toBe(before);
  });

  it('retains an S22 unknown outcome without resending or saving a draft', async () => {
    const { markId } = constructSample1Conflict(store, book);
    const conflict = conflictOf(store, book, markId);
    const unknownInput = { manuscriptId: book.manuscriptId, branchId: book.branchId, markId, basisDigest: conflict.basisDigest, unitIndex: conflictUnitIndex(conflict) };
    const unknownCalls: StubCall[] = [];
    const unknown = requests(live(stubTransport(unknownCalls, () => AUTHORED_REGENERATION_ANSWER, { unknown: true }), {
      validation: { ...VALIDATION, case: 'sample1-conflict-unknown' },
    }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await settled(unknown, unknown.regenerate(unknownInput).requestId);
      expect(result.kind === 'conflict-regenerate' && result.regeneration).toMatchObject({ outcome: 'failed', outcomeUnknown: true });
    }
    expect(unknownCalls).toHaveLength(1);
    expect(conflictOf(store, book, markId).draft).toBeNull();
  });

  it('sends the conflict unit under its own rule and category, files it as S22, and saves the draft with the rule as lineage', async () => {
    const { markId } = constructSample1Conflict(store, book);
    const conflict = conflictOf(store, book, markId);
    const unitIndex = conflictUnitIndex(conflict);
    const calls: StubCall[] = [];
    const fast = requests(live(stubTransport(calls, () => AUTHORED_REGENERATION_ANSWER)));
    const started = fast.regenerate({ manuscriptId: book.manuscriptId, branchId: book.branchId, markId, basisDigest: conflict.basisDigest, unitIndex });
    const read = await settled(fast, started.requestId);
    expect(read.kind === 'conflict-regenerate' && read.regeneration.outcome).toBe('drafted');
    expect(calls).toHaveLength(1);
    const body = JSON.parse(calls[0]!.body) as { tools?: unknown; messages: Array<{ role: string; content: string }> };
    // #893 rev 8: as for 润色, the admitted retrieval registers no tool under the frozen no-tool contract.
    expect(livePolicy.providerProcessing.admittedRules.find((rule) => rule.taskKinds.includes('conflict-regenerate'))!.localTools.targetedRetrieval.allowed).toBe(true);
    expect(body.tools).toBeUndefined();
    expect(sha256Hex(canonicalJson(body.messages))).toBe(sha256Hex(canonicalJson([
      { role: 'system', content: CONFLICT_REGENERATE_PROMPT_CONTRACT.systemPrompt },
      { role: 'user', content: buildConflictRegenerateMessage(regenerationRegionOf(conflict, unitIndex)) },
    ])));
    expect((await ledgerLines()).map((line) => [line.itemId, line.purpose, line.outcome, line.validation?.step])).toEqual([
      ['S22/conflict-regenerate/1', 'conflict-regenerate', 'transmitted', 'conflict-regenerate/unit'],
    ]);
    const drafted = conflictOf(store, book, markId);
    expect(drafted.draft!.resolutions[unitIndex]).toEqual({ resolution: 'edited', text: AUTHORED_REGENERATION });
    expect(drafted.draft!.regeneration?.unitIndex).toBe(unitIndex);
  });
});

it('uses Book memory in actual production polish and conflict regeneration', async () => {
  const binding = ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0];
  const connection = store.saveModelServiceConnection('合成记忆连接', null, 'ready', binding.route);
  const configured = { ...binding, credentialReference: connection.credentialReference };
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', configured);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy,
    live: { ...configured, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  store.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'book', bookId: book.bookId },
    categoryId: 'style-and-format', text: '本书保留合成叙述节奏。', effect: 'guide' });
  const calls: StubCall[] = [];
  let answer = AUTHORED_POLISH_ANSWER;
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes(
    { scope: 'ordinary-production', nativeFetch: stubTransport(calls, () => answer) }, () => policy, () => connection.credentialReference,
    { resolve: async () => 'synthetic-memory-fast' }) });
  const fast = new FastRoleRequests(owner, store);
  try {
    const polish = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(polish.kind === 'editorial-polish' && polish.polish.state).toBe('suggested');
    const { markId } = constructSample1Conflict(store, book);
    const conflict = conflictOf(store, book, markId);
    answer = AUTHORED_REGENERATION_ANSWER;
    const regenerated = await settled(fast, fast.regenerate({ manuscriptId: book.manuscriptId, branchId: book.branchId, markId,
      basisDigest: conflict.basisDigest, unitIndex: conflictUnitIndex(conflict) }).requestId);
    expect(regenerated.kind === 'conflict-regenerate' && regenerated.regeneration.outcome).toBe('drafted');
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(JSON.parse(call.body).messages[0].content).toContain('本书保留合成叙述节奏。');
  } finally { owner.dispose(); await fast.settled(); }
});


it('runs polish, conflict regeneration and a scoped edit on the Pro model when no Flash model is chosen (#1620)', async () => {
  const route = ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0].route;
  const connection = store.saveModelServiceConnection('只选 Pro 的连接', null, 'ready', route);
  store.selectMainRoleModel(route, 'pro-only-model');
  const main = store.getConfiguredModelRoleBinding('main-editorial')!, flash = store.getConfiguredModelRoleBinding('foreground-flash')!;
  expect(flash).toEqual(main);
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', main, flash);
  const configured = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0], credentialReference: connection.credentialReference };
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: { ...configured, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const calls: StubCall[] = [];
  let answer = AUTHORED_POLISH_ANSWER;
  const runtime = { scope: 'ordinary-production' as const, nativeFetch: stubTransport(calls, () => answer) };
  const secretResolver = { resolve: async () => 'synthetic-pro-only-placeholder' };
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes(runtime, () => policy, () => connection.credentialReference, secretResolver) });
  const fast = new FastRoleRequests(owner, store, () => new Date(), frozen => {
    if (frozen === null) throw new Error('missing scoped binding');
    return owner.fork(productionFastRoleRoutes(runtime, () => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null, frozen),
      () => frozen.credentialReference, secretResolver));
  });
  try {
    const polish = await settled(fast, fast.polish(book.bookId, { selection: polishSelectionOf(store, book) }).taskId);
    expect(polish.kind === 'editorial-polish' && polish.polish.state).toBe('suggested');
    const { markId } = constructSample1Conflict(store, book);
    const conflict = conflictOf(store, book, markId);
    answer = AUTHORED_REGENERATION_ANSWER;
    const regenerated = await settled(fast, fast.regenerate({ manuscriptId: book.manuscriptId, branchId: book.branchId, markId,
      basisDigest: conflict.basisDigest, unitIndex: conflictUnitIndex(conflict) }).requestId);
    expect(regenerated.kind === 'conflict-regenerate' && regenerated.regeneration.outcome).toBe('drafted');
    answer = SCOPED_EDIT_AUTHORED_ANSWER;
    const scoped = fast.scopedEdit(book.bookId, { ...scopedEditJourneyInput(store, book, store.inspectAiEditLocks(book).digest), clientCommandId: randomUUID() });
    await fast.settled();
    expect(fast.inspectScopedEdit(book.bookId, scoped.requestId).state).toBe('applied');
    expect(calls.map((call) => [call.url, JSON.parse(call.body).model])).toEqual(Array(3).fill([main.endpoint, 'pro-only-model']));
  } finally { owner.dispose(); await fast.settled(); }
});


it('refuses a remembered per-Task model its channel can no longer send, keeps the role out of its place, and starts once it is cleared (#1582, #1887)', async () => {
  const go = store.saveModelServiceConnection('记住的选择', null, 'ready', 'opencode-go');
  // The account catalogue lists the /responses model, so only #1582 rules it out.
  store.cacheModelServiceModels(go, [{ modelId: 'deepseek-v4.1-flash', modelLabel: 'DeepSeek V4.1 Flash' }, { modelId: 'gpt-5.6-luna', modelLabel: 'GPT 5.6 Luna' }]);
  const main = store.getConfiguredModelRoleBinding('main-editorial')!;
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', main, main);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy,
    live: { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0], credentialReference: go.credentialReference, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const calls: StubCall[] = [];
  const runtime = { scope: 'ordinary-production' as const, nativeFetch: stubTransport(calls, () => SCOPED_EDIT_AUTHORED_ANSWER) };
  const secretResolver = { resolve: async () => 'synthetic-remembered-placeholder' };
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes(runtime, () => policy, () => go.credentialReference, secretResolver) });
  const fast = new FastRoleRequests(owner, store, () => new Date(), frozen => {
    if (frozen === null) throw new Error('missing scoped binding');
    return owner.fork(productionFastRoleRoutes(runtime, () => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null, frozen),
      () => frozen.credentialReference, secretResolver));
  });
  try {
    const ask = (more: object) => fast.scopedEdit(book.bookId, { ...scopedEditJourneyInput(store, book, store.inspectAiEditLocks(book).digest), clientCommandId: randomUUID(), ...more });
    expect(() => ask({ executionConfig: { modelConnectionId: go.connectionId, modelId: 'gpt-5.6-luna' }, rememberedChoice: true }))
      .toThrow(expect.objectContaining({ code: 'MODEL_ROUTE_NOT_SERVED', message: MODEL_ROUTE_NOT_SERVED_REASON }) as Error);
    expect(() => ask({ executionConfig: { modelConnectionId: go.connectionId, modelId: 'a-model-the-list-dropped' }, rememberedChoice: true }))
      .toThrow(expect.objectContaining({ code: 'MODEL_CHOICE_NOT_LISTED', message: expect.stringContaining('没有改用其他模型') as string }) as Error);
    await fast.settled();
    expect(calls).toEqual([]);
    const started = ask({ executionConfig: {}, rememberedChoice: false });
    await fast.settled();
    expect(fast.inspectScopedEdit(book.bookId, started.requestId).state).toBe('applied');
    expect(calls.map((call) => JSON.parse(call.body).model)).toEqual([main.model]);
  } finally { owner.dispose(); await fast.settled(); }
});


it('names a lost Flash model for 润色 and regeneration, leaves the draft and the manuscript as they were, and answers once it is usable again (#1887)', async () => {
  store.saveModelServiceConnection('合成 Pro', null, 'ready', 'opencode-go');
  const flash = store.saveModelServiceConnection('合成 Flash', null, 'ready', 'deepseek-open-platform');
  store.selectFastRoleModel('deepseek-open-platform', flash.binding.modelId);
  const calls: StubCall[] = [], configured = () => store.getConfiguredModelRoleBinding('foreground-flash');
  const policy = () => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', store.getConfiguredModelRoleBinding('main-editorial'), configured());
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy: policy(), live: null });
  // The service's own composition: the route, its reference and the roles are read again for every question.
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, modelRoles: () => store.getModelRoles(), live: productionFastRoleRoutes(
    { scope: 'ordinary-production', nativeFetch: stubTransport(calls, () => AUTHORED_POLISH_ANSWER) }, policy, () => configured()?.credentialReference ?? null, { resolve: async () => 'synthetic-lost-flash' }) });
  const fast = new FastRoleRequests(owner, store);
  try {
    const { markId } = constructSample1Conflict(store, book), conflict = conflictOf(store, book, markId);
    const regenerate = () => fast.regenerate({ manuscriptId: book.manuscriptId, branchId: book.branchId, markId, basisDigest: conflict.basisDigest, unitIndex: conflictUnitIndex(conflict) });
    const polish = () => fast.polish(book.bookId, { selection: polishSelectionOf(store, book) });
    store.setModelServiceCredentialState(flash.credentialReference, 'missing');
    const reason = `已选的模型「${flash.binding.modelLabel}」现在不能使用：它的渠道没有可用的密钥。没有发送，也没有改用其他模型；请在「设置 › 模型服务」里处理这个渠道，或重新选择模型。`;
    expect(fastInteractionRoutes(owner, book.bookId)).toMatchObject({ editorialPolish: { available: false, reason }, conflictRegenerate: { available: false, reason } });
    for (const ask of [polish, regenerate]) expect(ask).toThrow(expect.objectContaining({ code: 'FAST_ROLE_ROUTE_UNAVAILABLE', message: reason }) as Error);
    // A finding's follow-up stays with the connection that raised it, so today's roles say nothing about it.
    expect(owner.refusal('review-finding-dialogue')).not.toContain('已选的模型');
    await fast.settled();
    expect(calls).toEqual([]);
    expect(conflictOf(store, book, markId)).toEqual(conflict);
    store.setModelServiceCredentialState(flash.credentialReference, 'ready');
    const answered = await settled(fast, polish().taskId);
    expect(answered.kind === 'editorial-polish' && answered.polish.state).toBe('suggested');
    expect(calls.map((call) => JSON.parse(call.body).model)).toEqual([flash.binding.modelId]);
    // None chosen is the other case, and still reads as one.
    store.clearFlashModel(); store.setModelServiceCredentialState(store.getModelServiceRouteConnection('opencode-go')!.credentialReference, 'ready');
    expect(owner.refusal('editorial-polish')).toBeNull();
  } finally { owner.dispose(); await fast.settled(); }
});


it('sends a lighter task nowhere while its chosen Flash model is unusable, and to 前台 Pro only when none is chosen or it is named (#1887)', async () => {
  const main = store.saveModelServiceConnection('合成 Pro', null, 'ready', 'opencode-go'), flash = store.saveModelServiceConnection('合成 Flash', null, 'ready', 'deepseek-open-platform');
  store.selectFastRoleModel('deepseek-open-platform', flash.binding.modelId);
  const calls: StubCall[] = [], runtime = { scope: 'ordinary-production' as const, nativeFetch: stubTransport(calls, () => SCOPED_EDIT_AUTHORED_ANSWER) };
  const secretResolver = { resolve: async () => 'synthetic-flash-placeholder' };
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', store.getConfiguredModelRoleBinding('main-editorial'), store.getConfiguredModelRoleBinding('foreground-flash'));
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy,
    live: { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0], credentialReference: main.credentialReference, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes(runtime, () => policy, () => flash.credentialReference, secretResolver) });
  const fast = new FastRoleRequests(owner, store, () => new Date(), frozen => {
    if (frozen === null) throw new Error('missing scoped binding');
    return owner.fork(productionFastRoleRoutes(runtime, () => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null, frozen), () => frozen.credentialReference, secretResolver));
  });
  const edit = (more: object = {}) => fast.scopedEdit(book.bookId, { ...scopedEditJourneyInput(store, book, store.inspectAiEditLocks(book).digest), clientCommandId: randomUUID(), ...more });
  try {
    store.setModelServiceCredentialState(flash.credentialReference, 'needs-attention');
    expect(() => edit()).toThrow(expect.objectContaining({ code: 'MODEL_CONNECTION_NEEDS_ATTENTION', message: expect.stringContaining('没有改用其他模型') as string }) as Error);
    await fast.settled();
    expect(calls).toEqual([]);
    // The editor may still name the other connection for this one task.
    const named = edit({ executionConfig: { modelConnectionId: main.connectionId } });
    await fast.settled();
    expect(fast.inspectScopedEdit(book.bookId, named.requestId).state).toBe('applied');
    expect(calls.map((call) => JSON.parse(call.body).model)).toEqual([main.binding.modelId]);
  } finally { owner.dispose(); await fast.settled(); }
});


it('refuses at launch a stored model its channel cannot send, before any transport call (#1582)', async () => {
  const connection = store.saveModelServiceConnection('0.7.3 的选择', null, 'ready', 'opencode-go');
  store.close();
  // A Pro choice 0.7.3 accepted: OpenCode Go declares this model on its /responses route only.
  const database = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  try { database.prepare('UPDATE model_service_connections SET model_id = ? WHERE connection_id = ?').run('gpt-5.6-luna', connection.connectionId); writeModelRoleChoice(database, 'foreground-pro', { connectionId: connection.connectionId, modelId: 'gpt-5.6-luna' }); } finally { database.close(); }
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', null, null);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: null });
  const nativeFetch = vi.fn();
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes({ scope: 'ordinary-production', nativeFetch: nativeFetch as unknown as typeof fetch },
    () => policy, () => connection.credentialReference, { resolve: vi.fn(async () => 'synthetic-unserved-placeholder') }) });
  const fast = new FastRoleRequests(owner, store, () => new Date(), () => owner);
  try {
    let refused: unknown;
    try { fast.scopedEdit(book.bookId, { ...scopedEditJourneyInput(store, book, store.inspectAiEditLocks(book).digest), clientCommandId: randomUUID() }); }
    catch (error) { refused = error; }
    expect(refused).toMatchObject({ code: 'MODEL_ROUTE_NOT_SERVED', message: MODEL_ROUTE_NOT_SERVED_REASON });
    await fast.settled();
    expect(nativeFetch).not.toHaveBeenCalled();
  } finally { owner.dispose(); await fast.settled(); }
});


it('freezes separate scoped launch bindings and replays a command after role settings change (#1455)', async () => {
  const second = await importSample1Book(store, roots.codeRoot, '并行局部修改');
  const binding = ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0];
  const connection = store.saveModelServiceConnection('局部修改连接', null, 'ready', binding.route);
  seedModelEfforts(store, binding.route, { 'scoped-choice-one': ['high'], 'scoped-choice-two': ['low'] });
  store.selectFastRoleModel(binding.route, binding.model, 'low');
  const defaults = store.getConfiguredModelRoleBinding('foreground-flash')!;
  const configured = { ...binding, credentialReference: connection.credentialReference };
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', configured, defaults);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy,
    live: { ...configured, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const calls: StubCall[] = [];
  const runtime = { scope: 'ordinary-production' as const, nativeFetch: stubTransport(calls, () => SCOPED_EDIT_AUTHORED_ANSWER) };
  const secretResolver = { resolve: async () => 'synthetic-scoped-placeholder' };
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes(runtime, () => policy,
    () => connection.credentialReference, secretResolver) });
  const fast = new FastRoleRequests(owner, store, () => new Date(), frozen => {
    if (frozen === null) throw new Error('missing scoped binding');
    const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null, frozen);
    return owner.fork(productionFastRoleRoutes(runtime, () => policy, () => frozen.credentialReference, secretResolver,
      undefined, undefined, () => frozen.reasoningEffort));
  });
  try {
    const input = { ...scopedEditJourneyInput(store, book, store.inspectAiEditLocks(book).digest), clientCommandId: randomUUID(),
      executionConfig: { modelId: 'scoped-choice-one', reasoningEffort: 'high' } };
    const one = fast.scopedEdit(book.bookId, input);
    const two = fast.scopedEdit(second.bookId, { ...scopedEditJourneyInput(store, second, store.inspectAiEditLocks(second).digest),
      clientCommandId: randomUUID(), executionConfig: { modelId: 'scoped-choice-two', reasoningEffort: 'low' } });
    expect(store.getConfiguredModelRoleBinding('foreground-flash')).toEqual(defaults);
    store.selectFastRoleModel(binding.route, binding.model, 'off');
    await fast.settled();
    const first = fast.inspectScopedEdit(book.bookId, one.requestId), other = fast.inspectScopedEdit(second.bookId, two.requestId);
    expect(first.state).toBe('applied'); expect(other.state).toBe('applied');
    expect(fast.scopedEdit(book.bookId, input).requestId).toBe(one.requestId);
    expect(calls.map(call => { const body = JSON.parse(call.body); return [body.model, body.reasoning_effort]; }).sort())
      .toEqual([['scoped-choice-one', 'high'], ['scoped-choice-two', 'low']]);
    expect(store.getEditorialMarkCard(book.manuscriptId, book.branchId, first.markIds[0]!).source.modelLabel).toContain('scoped-choice-one@high');
    expect(store.getEditorialMarkCard(second.manuscriptId, second.branchId, other.markIds[0]!).source.modelLabel).toContain('scoped-choice-two@low');
  } finally { owner.dispose(); await fast.settled(); }
});


/** The 局部修改 composer over the real main-process handler, request decoder, requests and store; only Electron and the transport are stubs. */
async function composerOverStore() {
  const binding = ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0];
  const connection = store.saveModelServiceConnection('合成局部修改连接', null, 'ready', binding.route);
  seedModelEfforts(store, binding.route, { 'seen-default': ['high'], 'later-default': ['low'], 'own-choice': ['low'] });
  store.selectFastRoleModel(binding.route, 'seen-default', 'high');
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', { ...binding, credentialReference: connection.credentialReference }, store.getConfiguredModelRoleBinding('foreground-flash'));
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy,
    live: { ...binding, credentialReference: connection.credentialReference, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const calls: StubCall[] = [], runtime = { scope: 'ordinary-production' as const, nativeFetch: stubTransport(calls, () => SCOPED_EDIT_AUTHORED_ANSWER) };
  const secretResolver = { resolve: async () => 'synthetic-composer-placeholder' };
  const owner = new FastRoleExecutionOwner({ requestGovernor, fixture: null, live: productionFastRoleRoutes(runtime, () => policy, () => connection.credentialReference, secretResolver) });
  const fast = new FastRoleRequests(owner, store, () => new Date(), (frozen) => owner.fork(productionFastRoleRoutes(runtime,
    () => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null, frozen!), () => frozen!.credentialReference, secretResolver, undefined, undefined, () => frozen!.reasoningEffort)));
  const journey = scopedEditJourneyInput(store, book, store.inspectAiEditLocks(book).digest), pin = journey.scope.mode === 'selected-only' ? journey.scope.span[0]! : null!;
  const asked: StartScopedAiEditInput[] = [], received: StartScopedAiEditInput[] = [], statuses: string[] = [], control = { remembered: {} as RuntimeExecutionConfig, unreadable: false, preferences: 'readable' as 'readable' | 'failing' | 'damaged', lost: 0, change: () => undefined as void };
  const frame = {}, window = { isDestroyed: () => false, webContents: { id: 1, mainFrame: frame } }, event = { sender: { id: 1 }, senderFrame: frame };
  const owned = { window, bookId: book.bookId, route: { kind: 'book', bookId: book.bookId, manuscriptId: book.manuscriptId, branchId: book.branchId, destination: 'manuscript' }, routeGeneration: 1, routeRequestSequence: 1,
    manuscriptCapabilities: new Map([[`${book.manuscriptId}:${book.branchId}`, { bookId: book.bookId, routeGeneration: 1 }]]) };
  const call = async (op: string, input: unknown) => {
    const request = decodeRequest(Buffer.from(JSON.stringify({ id: randomUUID(), op, input })));
    const { bookId, ...decoded } = request.input as StartScopedAiEditInput & { bookId: string };
    received.push(decoded);
    // As the service client hands a refused frame on: its code and its words.
    try { return fast.scopedEdit(bookId, decoded); } catch (error) { throw new ServiceCallError((error as { code: string }).code, (error as Error).message); }
  };
  let kept: PreferenceValues = preferenceDefaults();
  const unused = () => { throw new Error('Unexpected application effect'); };
  const unregister = registerRendererHandlers(...[{ call }, () => owned, () => true, unused, unused, (effect: () => Promise<unknown>) => effect(), {}, unused, unused, unused, unused, unused, unused, unused, unused, {}, {}, () => false,
    () => undefined, unused, () => undefined, unused, () => false, { read: () => ({ values: kept }), save: ({ key, value }: { key: string; value: unknown }) => { kept = { ...kept, [key]: value }; } }, () => [], () => [], false] as unknown as Parameters<typeof registerRendererHandlers>);
  const settings = async () => {
    if (control.unreadable) throw new Error('unreadable');
    const connections = store.getModelServiceConnections();
    return modelServiceSettingsProjection({ proxy: { mode: 'direct' }, connection: null, connections, modelRoles: store.getModelRoles(), launchPolicy: policy,
      channels: modelServiceChannels((route) => store.getModelServiceModels(route)) }, connections, store.getSearchBackendSettings(), true, 'win32');
  };
  const host = { api: { getModelServiceSettings: settings, inspectAiEditLocks: async () => store.inspectAiEditLocks(book), inspectScopedAiEdit: async ({ requestId }: { requestId: string }) => fast.inspectScopedEdit(book.bookId, requestId),
    startScopedAiEdit: async (input: StartScopedAiEditInput) => {
      asked.push(input); control.change();
      const answered = await handlers.get(IPC_CHANNELS.startScopedAiEdit)!(event, input) as RendererCallResult<ScopedAiEditProjection>;
      if (!answered.ok) throw Object.assign(new Error(answered.error.message), { code: answered.error.code });
      const answer = answered.result;
      if (control.lost-- > 0) throw Object.assign(new Error('合成：回应没有收到。'), { code: 'SERVICE_RESPONSE_LOST' });
      return answer;
    } },
    preferences: async () => {
      if (control.preferences === 'failing') throw new Error('unreadable');
      return control.preferences === 'damaged' ? { values: preferenceDefaults(), notice: '合成：偏好文件有一部分不能读取。' }
        : { values: { ...preferenceDefaults(), 'model.dispatchChoices': { 'scoped-ai-edit': control.remembered } }, notice: null };
    },
    flush: async () => undefined, current: () => ({ manuscriptId: book.manuscriptId, branchId: book.branchId, revisionId: journey.baseRevisionId, journalSequence: journey.expectedJournalSequence, aiLocksDigest: journey.expectedLocksDigest }),
    refresh: async () => undefined, setStatus: (text: string) => { statuses.push(text); }, errorMessage: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback };
  const open = async () => {
    const mount = document.createElement('div');
    const { element } = openScopedAiEditComposer(host as never, { selection: { manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: pin.blockId, baseRevisionId: journey.baseRevisionId, expectedJournalSequence: journey.expectedJournalSequence,
      blockId: pin.blockId, baseBlockDigest: pin.blockDigest, fromGrapheme: pin.fromGrapheme, toGrapheme: pin.toGrapheme, selectedText: '所选', span: [pin] } as never, quote: '所选', sectionHeadingBlockId: null, mount });
    const find = <Node extends HTMLElement>(selector: string) => element.querySelector<Node>(selector)!;
    const shows = (words: string) => vi.waitFor(() => expect(find('.dispatch-chooser summary').textContent).toContain(words));
    const words = find<HTMLTextAreaElement>('[data-scoped-ai-edit="instruction"]'), submit = find<HTMLButtonElement>('[data-scoped-ai-edit="submit"]');
    words.value = journey.instruction;
    return { find, shows, words, send: async () => { const before = statuses.length; element.dispatchEvent({ type: 'submit', preventDefault: () => undefined } as never); await vi.waitFor(() => expect(submit.disabled && mount.contains(element)).toBe(false)); await vi.waitFor(() => expect(statuses.length).toBeGreaterThan(before)); } };
  };
  return { binding, connection, control, calls, asked, received, statuses, open, remembers: () => kept['model.dispatchChoices']['scoped-ai-edit'], models: () => calls.map((call) => JSON.parse(call.body).model as string), done: async () => { await fast.settled(); }, dispose: async () => { unregister(); handlers.clear(); owner.dispose(); await fast.settled(); } };
}

describe('the default model the 局部修改 composer shows (#1887)', () => {
  let restore: () => void;
  beforeEach(() => { restore = installMiniDom(); vi.stubGlobal('window', { setTimeout, clearTimeout }); });
  afterEach(() => { vi.unstubAllGlobals(); restore(); });

  it('is the only one sent to: changed before the send it sends nothing, keeps the words, and is shown and used once read again', async () => {
    const made = await composerOverStore();
    try {
      const form = await made.open(); await form.shows('seen-default');
      made.control.change = () => { store.selectFastRoleModel(made.binding.route, 'later-default', 'low'); made.control.change = () => undefined; };
      await form.send();
      expect(made.statuses.at(-1)).toContain('设置里的默认模型有了变化，这次没有修改，也没有发送');
      expect([made.calls, form.words.value.length > 0]).toEqual([[], true]);
      await form.shows('later-default');
      await form.send(); await made.done();
      expect(made.models()).toEqual(['later-default']);
      // The default is compared, never turned into the editor's own choice.
      expect(made.asked.map((input) => [input.executionConfig, input.rememberedChoice])).toEqual([[{}, false], [{}, false]]);
      expect(made.asked[0]!.clientCommandId).not.toBe(made.asked[1]!.clientCommandId);
      expect(made.remembers()).toEqual({});
      // What the service decoded is exactly what the composer showed each time: the main process hands it on unchanged.
      const named = (modelId: string, reasoningEffort: string) => ({ modelConnectionId: made.connection.connectionId, modelId, reasoningEffort });
      expect(made.received.map((input) => input.shownDefault)).toEqual([named('seen-default', 'high'), named('later-default', 'low')]);
      expect(made.received).toEqual(made.asked);
    } finally { await made.dispose(); }
  });

  it('is sent to when it did not change', async () => {
    const made = await composerOverStore();
    try {
      const form = await made.open(); await form.shows('seen-default'); await form.send(); await made.done();
      expect(made.models()).toEqual(['seen-default']);
    } finally { await made.dispose(); }
  });

  it('does not hold a remembered choice to the default', async () => {
    const made = await composerOverStore();
    try {
      made.control.remembered = { modelConnectionId: made.connection.connectionId, modelId: 'own-choice', reasoningEffort: 'low' };
      const form = await made.open(); await form.shows('own-choice');
      store.selectFastRoleModel(made.binding.route, 'later-default', 'low');
      await form.send(); await made.done();
      expect([made.models(), made.received[0]!.shownDefault, made.remembers()]).toEqual([['own-choice'], undefined, made.control.remembered]);
    } finally { await made.dispose(); }
  });

  it('answers the same command again after a lost reply, whatever the default is by then, and sends once', async () => {
    const made = await composerOverStore();
    try {
      const form = await made.open(); await form.shows('seen-default');
      made.control.lost = 1; await form.send(); await made.done();
      store.selectFastRoleModel(made.binding.route, 'later-default', 'low');
      await form.send(); await made.done();
      expect([made.models(), made.asked[0]!.clientCommandId === made.asked[1]!.clientCommandId]).toEqual([['seen-default'], true]);
    } finally { await made.dispose(); }
  });

  it.each([['failing', '重新读取'], ['failing', '恢复默认'], ['damaged', '重新读取'], ['damaged', '恢复默认']] as const)('takes a last choice it cannot read again (%s) for unknown, not for none, and sends after %s', async (preferences, recover) => {
    const made = await composerOverStore();
    try {
      const form = await made.open(); await form.shows('seen-default');
      store.selectFastRoleModel(made.binding.route, 'later-default', 'low'); made.control.preferences = preferences;
      await form.send(); await form.shows('请重新选择'); await form.send();
      expect([made.calls, made.asked.length, made.statuses.at(-1)]).toEqual([[], 1, expect.stringContaining('没有读到上次为这类任务选的模型')]);
      expect(form.words.value.length).toBeGreaterThan(0);
      if (recover === '重新读取') { made.control.preferences = 'readable'; form.find('[data-dispatch-reread]').click(); } else form.find('.dispatch-chooser-panel button').click();
      await form.shows('later-default'); await form.send(); await made.done();
      expect(made.models()).toEqual(['later-default']);
    } finally { await made.dispose(); }
  });

  it('keeps a default the editor chose here, although the last choice cannot be read when it is read again', async () => {
    const made = await composerOverStore();
    try {
      made.control.remembered = { modelConnectionId: made.connection.connectionId, modelId: 'own-choice', reasoningEffort: 'low' };
      const form = await made.open(); await form.shows('own-choice');
      form.find('.dispatch-chooser-panel button').click(); await form.shows('seen-default');
      store.selectFastRoleModel(made.binding.route, 'later-default', 'low'); made.control.preferences = 'failing';
      await form.send(); expect(made.calls).toEqual([]);
      await form.shows('later-default'); await form.send(); await made.done();
      expect([made.models(), made.remembers()]).toEqual([['later-default'], {}]);
    } finally { await made.dispose(); }
  });

  it('sends nothing while the changed default cannot be read again, and goes on after 重新读取', async () => {
    const made = await composerOverStore();
    try {
      const form = await made.open(); await form.shows('seen-default');
      store.selectFastRoleModel(made.binding.route, 'later-default', 'low'); made.control.unreadable = true;
      await form.send(); await form.shows('没有读到'); await form.send();
      expect([made.calls, made.asked.length, made.statuses.at(-1)]).toEqual([[], 1, expect.stringContaining('没有读到模型设置')]);
      made.control.unreadable = false; form.find('[data-dispatch-reread]').click(); await form.shows('later-default');
      await form.send(); await made.done();
      expect(made.models()).toEqual(['later-default']);
    } finally { await made.dispose(); }
  });
});
