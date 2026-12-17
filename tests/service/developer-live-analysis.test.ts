import { DatabaseSync } from 'node:sqlite';
import { runSynthesisKind } from '../../src/service/review/run-synthesis-kind.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorialStore } from '../../src/service/store.js';
import { BackgroundAnalysisDispatcher } from '../../src/service/background-analysis.js';
import { describeComposition } from '../../src/service/harness/primary-agent-harness.js';
import { ACTIVE_SET_VERSION, DEVELOPER_LIVE_POLICY_BINDING, DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import type { DevelopmentValidationIntent } from '../../src/shared/protocol.js';
import { BaselineAnalysisExecutionOwner, DEVELOPER_LIVE_TRANSMITTABLE_SOURCE_DIGESTS } from '../../src/service/analysis/execution.js';
import {
  SAMPLE1_SOURCE_DIGEST,
  blockedReasons,
  namedNonEffects,
  providerConsequence,
} from '../../src/service/analysis/baseline-analysis-store.js';
import { BASELINE_PROMPT_CONTRACT_DIGEST, unitRequestDigest } from '../../src/service/analysis/contract.js';
import { RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST } from '../../src/service/analysis/run-report-contract.js';
import { clarificationPromptContractDigest } from '../../src/service/provider/clarification-contract.js';
import { reviewCategoryContractInput, reviewCategoryEntry } from '../../src/service/review/category-configuration.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
// The current baseline samples under sampling contract /2 (Issue #826).
import {
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST,
  assuranceSamplingRequestDigest,
  parseAssuranceSamplingListedRefs,
  parseAssuranceSamplingMessageHeader,
} from '../../src/service/analysis/assurance-sampling-contract.js';
import { loadModelFixture, resolveFixtureEntry, type ModelFixture } from '../../src/service/provider/model-fixture.js';
import {
  ownBlockIdsOf,
  substituteAssuranceSamplingRefPlaceholders,
  substituteBlockPlaceholders,
  substituteCrossUnitBlockPlaceholders,
} from '../../src/service/provider/local-deterministic-adapter.js';
import { BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST, crossUnitRequestDigest, parseCrossUnitCitedBlocks, parseCrossUnitMessageHeader } from '../../src/service/analysis/cross-unit-contract.js';
import { runReportUsageReconciles } from '../../src/service/analysis/run-report.js';
import { PLAN_CEILING_LAUNCH_REASON } from '../../src/service/analysis/plan-edits.js';
import { PLAN_EDIT_DRIFT_REASON } from '../../src/service/task-plan.js';
import {
  OPENCODE_GO_ROUTE_PROFILE,
  OPENCODE_GO_SESSION_HEADER,
  OPENCODE_GO_USER_AGENT,
} from '../../src/service/provider/deepseek-adapter.js';
import {
  PROVIDER_LEDGER_FILE,
  ProviderResultCache,
  isItemLine,
  providerRequestDigest,
} from '../../src/service/provider/provider-result-cache.js';
import { DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE } from '../../src/shared/protected-secret-identity.js';
import { PUBLIC_SAMPLEBOOKS } from '../../src/shared/public-samplebooks.js';
import {
  BASELINE_ANALYSIS_MODE_GOALS,
  BASELINE_ANALYSIS_TASK_GOAL,
  reviewCategoryModeGoal,
  type BaselineAnalysisProjection,
  type DeveloperLiveCeiling,
  type LaunchPolicyProjection,
} from '../../src/shared/protocol.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { ADMITTED_BASELINE_DOCX, composeManuscriptDocx } from '../support/composed-fixture.js';
import {
  SAMPLE1_UNITS,
  importSample1Book,
  pinEditorialWorkspaceProfileRevision2,
  recordMissingCredentialConnection,
} from '../support/sample1-baseline.js';

// One explicit model-request capability per test application.
// Registered first: the stack-ordered final hook runs after existing consumer teardown.
let requestGovernor: ModelRequestGovernor;
beforeEach(() => { requestGovernor = new ModelRequestGovernor(); });
afterEach(async () => { requestGovernor.close(); await requestGovernor.whenIdle(); });

// Service-integration suite (L2) for the developer-live scope. Everything is real except the
// transport: the store, the plan, the pinned DSH composition, the Egress Gate, the Credential
// Broker, the Provider Test Ledger, and the Provider Result Cache all run exactly as they do on a
// developer host. The transport is a stub function, so no socket is opened, no host is resolved, and
// no credential value beyond a local placeholder exists. The manuscript is exact `sample1` (ADR 0043).

const FIXTURES_ROOT = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
/** Either bound form: an explicit launch total, or the policy's per-frozen-unit default (ADR 0070). */
type Ceiling = DeveloperLiveCeiling;
const CEILING: Ceiling = { kind: 'tokens', maxTotalTokens: 500_000 };
/** The development validation every live Run here belongs to (Issue #808). */
const VALIDATION: DevelopmentValidationIntent = { family: 'baseline-analysis', case: 'sample1-whole-book', delta: null };
/**
 * The V4.1 developer-live composition: zero tools, no Session log; model identity changes its digest, and so does the baseline
 * prompt contract (/2 since Issue #826) — the digest the #826 developer-live checkpoint recorded.
 */
const DEV_LIVE_COMPOSITION_DIGEST = 'f6073bb92d23e6507005bdc72153da48cedd89d461f47a860a557af7b94041cd';
/** What a developer-live launch binds when the form names no ceiling: 30,000 tokens per frozen unit. */
const POLICY_DEFAULT_CEILING: Ceiling = {
  kind: 'tokens-per-frozen-unit',
  tokensPerFrozenUnit: DEVELOPER_LIVE_POLICY_BINDING.defaultRunBudgetCeilingTokensPerFrozenUnit,
};
/** Eight unit turns, one reduction turn, one assurance-sampling anchor turn, one reflection turn. */
const FULL_CHAIN_TURNS = SAMPLE1_UNITS + 3;
type UnitAnswer = { text: string; usage: { inputTokens: number; outputTokens: number } };

interface StubCall {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

let roots: ServiceTestRoots;
let cacheRoot: string;
let launchPolicy: LaunchPolicyProjection;
/** Every store this test opened, so a failing assertion still releases the database file. */
let opened: EditorialStore[] = [];

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-developer-live-');
  cacheRoot = await mkdtemp(join(tmpdir(), 'ai7-provider-cache-'));
  opened = [];
  launchPolicy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'developer-live');
  expect(launchPolicy.integrityState).toBe('verified');
  expect(launchPolicy.operationalScope).toBe('developer-live');
});

afterEach(async () => {
  for (const store of opened) {
    try {
      await store.close();
    } catch {
      // Already closed by the test that opened it.
    }
  }
  await roots.dispose();
  await rm(cacheRoot, { recursive: true, force: true });
});

/** The trusted launch a developer-live host binds, with the ceiling under test. */
function liveBinding(ceiling: Ceiling) {
  return {
    operationalScope: 'developer-live' as const,
    policy: launchPolicy,
    live: {
      route: DEVELOPER_LIVE_POLICY_BINDING.route,
      model: DEVELOPER_LIVE_POLICY_BINDING.model,
      endpoint: DEVELOPER_LIVE_POLICY_BINDING.endpoint,
      credentialSlot: DEVELOPER_LIVE_POLICY_BINDING.credentialSlot,
      credentialReference: DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE,
      runBudgetCeiling: ceiling,
    },
  };
}

async function openLiveStore(dataRoot: string, ceiling: Ceiling = CEILING): Promise<EditorialStore> {
  const store = await EditorialStore.open(dataRoot, roots.codeRoot, {
    induceUnprovableReconciliation: false,
    persistLegacyReviewedDraft: false,
    induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false,
    interruptAfterAbandonObjectRemoval: false,
    // The live route replays no fixture, so no deterministic route is bound.
    baselineAnalysisRoute: null,
  });
  store.baselineAnalysisLedger.bindLaunch(liveBinding(ceiling));
  opened.push(store);
  return store;
}

/** One synthetic answer and the usage it reports, whatever turn it serves. */
interface StubAnswer extends UnitAnswer {}

/**
 * The deterministic fixture's answers for the whole v10 baseline chain: the eight unit results, and the
 * reduction and assurance-sampling entries keyed by the request digest the deterministic adapter
 * computes. The fixture carries no reflection entry, so the stub synthesizes a valid one — a
 * deterministic stand-in that keeps the chain closed without inventing fixture bytes.
 */
interface ChainAnswers {
  readonly units: Map<number, UnitAnswer>;
  readonly named: Map<string, UnitAnswer>;
}

const SYNTHETIC_REFLECTION: StubAnswer = {
  text: JSON.stringify({
    schema: 'ai7.analysis.run-report-reflection-result/1',
    items: [{ suggestion: '下次运行按单元预算复查重算范围，并保留跨单元归纳的主题分段。', basis: '本次账目显示单元数、重算数与归纳分段均为已知计数。' }],
  }),
  usage: { inputTokens: 30, outputTokens: 20 },
};

/**
 * A stub transport standing in for the captured native `fetch`. It answers the whole v10 baseline chain with
 * the synthetic results the deterministic fixture already carries, so the contract, the reducers,
 * the reducers' suboperations, and the coverage axes see exactly the material they see on the local
 * route. Block and finding identities are minted per import, so the stub substitutes exactly as the
 * deterministic adapter does, which is what makes the two routes comparable.
 */
function stubTransport(options: {
  calls: StubCall[];
  responses: Map<number, UnitAnswer>;
  /** The reduction and sampling answers, keyed by their request digests; absent means a 500 refusal. */
  named?: Map<string, UnitAnswer>;
  override?: (ordinal: number) => { status: number; body: unknown } | null;
  /** The reflection answer, when the policy names the reflection turn; defaults to the synthetic one. */
  reflection?: StubAnswer;
}): typeof fetch {
  const transport = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    options.calls.push({ url, headers: { ...init.headers }, body: init.body });
    const request = JSON.parse(init.body) as { messages: Array<{ role: string; content: string }> };
    const last = request.messages.at(-1)!;
    const text = last.content;
    const crossUnit = parseCrossUnitMessageHeader(text);
    const sampling = crossUnit === null ? parseAssuranceSamplingMessageHeader(text) : null;
    const reflection = crossUnit === null && sampling === null && text.startsWith('运行反思 ');
    if (crossUnit !== null || sampling !== null || reflection) {
      const answer = reflection
        ? options.reflection ?? SYNTHETIC_REFLECTION
        : options.named?.get(crossUnit !== null
          ? crossUnitRequestDigest(BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST, crossUnit.unitSetDigest)
          : assuranceSamplingRequestDigest(ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST, sampling!.unitOrdinal, sampling!.unitDigest, sampling!.sampleDigest));
      if (answer === undefined) return { status: 500, json: async () => ({ error: { message: 'no synthetic named answer' } }) };
      const content = crossUnit !== null
        ? substituteCrossUnitBlockPlaceholders(answer.text, parseCrossUnitCitedBlocks(text))
        : sampling !== null
          ? substituteAssuranceSamplingRefPlaceholders(answer.text, parseAssuranceSamplingListedRefs(text))
          : answer.text;
      return {
        status: 200,
        json: async () => ({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: answer.usage.inputTokens, completion_tokens: answer.usage.outputTokens },
        }),
      };
    }
    const ordinal = Number(/^分析单元 (\d+)\//u.exec(text)?.[1] ?? '0');
    const forced = options.override?.(ordinal) ?? null;
    if (forced !== null) return { status: forced.status, json: async () => forced.body };
    const answer = options.responses.get(ordinal);
    if (answer === undefined) return { status: 500, json: async () => ({ error: { message: 'no synthetic answer' } }) };
    // Block identities are minted per import, so a hand-written fixture cites them by placeholder.
    const substituted = substituteBlockPlaceholders(answer.text, ownBlockIdsOf(text));
    return {
      status: 200,
      json: async () => ({
        choices: [{ message: { content: substituted } }],
        usage: { prompt_tokens: answer.usage.inputTokens, completion_tokens: answer.usage.outputTokens },
      }),
    };
  };
  return transport as unknown as typeof fetch;
}

/**
 * The same stub transport, held open. Each call announces its arrival and then waits until the test
 * releases that call, so a Run can be observed while a unit is genuinely in flight rather than only
 * between units — which is the whole question the Run Liveness Signal answers. A released call
 * answers exactly as `stubTransport` would; nothing about the request changes.
 */
function heldTransport(options: {
  calls: StubCall[];
  responses: Map<number, UnitAnswer>;
  named?: Map<string, UnitAnswer>;
}): {
  transport: typeof fetch;
  arrived(index: number): Promise<void>;
  release(index: number): void;
} {
  const inner = stubTransport(options) as unknown as (url: string, init: { headers: Record<string, string>; body: string }) => Promise<unknown>;
  const arrivals: Array<() => void> = [];
  const gates: Array<() => void> = [];
  const arrived: Array<Promise<void>> = [];
  const held: Array<Promise<void>> = [];
  // Slots are made on demand from either side, so the test may wait on a call that has not arrived
  // and release one that has not either.
  const ensure = (index: number): void => {
    while (arrived.length <= index) {
      arrived.push(new Promise<void>((resolve) => arrivals.push(resolve)));
      held.push(new Promise<void>((resolve) => gates.push(resolve)));
    }
  };
  let next = 0;
  const transport = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const index = next;
    next += 1;
    ensure(index);
    arrivals[index]!();
    await held[index]!;
    return inner(url, init);
  };
  return {
    transport: transport as unknown as typeof fetch,
    arrived: (index) => { ensure(index); return arrived[index]!; },
    release: (index) => { ensure(index); gates[index]!(); },
  };
}

function owner(
  store: EditorialStore,
  nativeFetch: typeof fetch,
  ceiling: Ceiling = CEILING,
  policy: LaunchPolicyProjection = launchPolicy,
  validation: DevelopmentValidationIntent | null = VALIDATION,
): BaselineAnalysisExecutionOwner {
  return new BaselineAnalysisExecutionOwner({
    requestGovernor,
    ledger: store.baselineAnalysisLedger,
    launchPolicy: policy,
    fixture: null,
    // A local placeholder: the broker releases it to the transmit step and nothing else ever sees it.
    secretResolver: { resolve: async () => 'placeholder-development-key' },
    developerLive: { launch: { runBudgetCeiling: ceiling, providerCacheRoot: cacheRoot, validation }, nativeFetch },
  });
}

/** Import exact `sample1` into a live-bound store and freeze its plan; the manifest comes back with it. */
async function prepareLive(dataRoot: string, ceiling: Ceiling = CEILING): Promise<{
  store: EditorialStore;
  bookId: string;
  prepared: BaselineAnalysisProjection;
}> {
  const store = await openLiveStore(dataRoot, ceiling);
  const imported = await importSample1Book(store, roots.codeRoot, 'developer-live sample1');
  await pinEditorialWorkspaceProfileRevision2(store, imported.bookId);
  recordMissingCredentialConnection(store, 'developer-live 主编辑角色连接');
  let progress = store.createBaselineAnalysisPreparationWork(imported.bookId, BASELINE_ANALYSIS_TASK_GOAL, null, launchPolicy);
  while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
  return { store, bookId: imported.bookId, prepared: progress.projection! };
}

/**
 * The synthetic answers for a frozen plan, taken from the deterministic fixture so the contract, the
 * reducers, and the coverage axes see the same material they see on the local route: every unit's
 * result, plus the reduction and assurance-sampling entries keyed by the request digest the
 * deterministic adapter computes.
 */
async function unitAnswers(prepared: BaselineAnalysisProjection, usage?: { inputTokens: number; outputTokens: number }): Promise<ChainAnswers> {
  const fixture = await loadModelFixture(FIXTURES_ROOT, 'sample1-baseline-happy');
  const units = new Map<number, UnitAnswer>();
  for (const unit of prepared.coverageManifest!.units) {
    const digest = unitRequestDigest(BASELINE_PROMPT_CONTRACT_DIGEST, unit.ordinal, unit.digest);
    const entry = resolveFixtureEntry(fixture.entries, unit.ordinal, digest, 1);
    expect(entry?.response.kind, `fixture answer for unit ${unit.ordinal}`).toBe('unit-result');
    const response = entry!.response as { kind: 'unit-result'; text: string; usage: { inputTokens: number; outputTokens: number } };
    units.set(unit.ordinal, { text: response.text, usage: usage ?? response.usage });
  }
  const named = new Map<string, UnitAnswer>();
  for (const entry of fixture.entries.values()) {
    if (entry.unitOrdinal === 0 && entry.response.kind === 'unit-result') {
      named.set(entry.requestDigest, { text: entry.response.text, usage: entry.response.usage });
    }
  }
  return { units, named };
}

async function runLive(
  store: EditorialStore,
  bookId: string,
  prepared: BaselineAnalysisProjection,
  execution: BaselineAnalysisExecutionOwner,
): Promise<BaselineAnalysisProjection> {
  const authorized = store.authorizeBaselineAnalysis(bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
  execution.admitAndDispatch(authorized.dispatchRunRecordId!);
  await execution.whenIdle();
  return store.inspectBaselineAnalysis(bookId, (runRecordId) => execution.progressFor(runRecordId));
}

/** A fresh live plan with synthetic answers and a transport-call collector. */
async function liveScenario(ceiling: Ceiling = CEILING) {
  const live = await prepareLive(roots.dataRoot, ceiling);
  const { units: responses, named } = await unitAnswers(live.prepared);
  return { ...live, responses, named, calls: [] as StubCall[] };
}

/** The AI7 error code one call refuses with, or `no-throw`; the messages themselves are product text. */
function refusalCode(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return 'no-throw';
}

async function ledgerLines(root: string): Promise<Array<Record<string, unknown>>> {
  const raw = await readFile(join(root, PROVIDER_LEDGER_FILE), 'utf8');
  return raw.split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line) as Record<string, unknown>);
}

// Each case imports exact sample1 into a real store and runs a whole Run over it: on a busy background test guest that has
// taken longer than vitest's 5 s default (and its hooks longer than 10 s), failing the Ladder's `service` layer with no
// product cause. The bound only says when to give up; a case that hangs still fails.
vi.setConfig({ hookTimeout: 60_000 });

describe('the developer-live scope over exact sample1 with a stub transport', { timeout: 60_000 }, () => {
  it('persists salvaged truncated units and gaps only an unusable answer without resending (#1311 H4)', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const execution = owner(store, stubTransport({ calls, responses, named, override: (ordinal) => {
      if (ordinal > 4) return null;
      const answer = responses.get(ordinal)!;
      const content = ordinal === 4 ? 'unfinished text without JSON'
        : ordinal === 1 ? answer.text.slice(0, -1) + ',"unfinished":"' : answer.text;
      return { status: 200, body: { choices: [{ finish_reason: ordinal === 3 ? 'stop' : 'length', message: { content,
        ...(ordinal === 3 ? { tool_calls: [{ id: 'rejected', type: 'function', function: { name: 'unoffered', arguments: 'unparseable' } }] } : {}) } }],
        usage: { prompt_tokens: 30, completion_tokens: 20 } } };
    } }));
    const settled = await runLive(store, bookId, prepared, execution);
    expect(settled.resultSetRevision!.coverage).toMatchObject({ unitsClosed: 7, unitsTotal: 8, gapCount: 1 });
    expect(settled.resultSetRevision!.gaps.map((gap) => [gap.unitOrdinal, gap.code])).toEqual([[4, 'contract-invalid']]);
    const units = settled.resultSetRevision!.units;
    for (const ordinal of [1, 2, 3]) {
      const unit = units.find((entry) => entry.unitOrdinal === ordinal)!;
      expect(unit.state).toBe('closed');
      expect(unit.state === 'closed' && unit.salvaged).toEqual(expect.arrayContaining([
        expect.objectContaining({ reason: ordinal === 3 ? 'tool-call-rejected' : 'truncated' }),
      ]));
    }
    expect(calls.filter((call) => /^分析单元 [1-4]\//mu.test((JSON.parse(call.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content))).toHaveLength(4);
    await store.close();
  });

  it('keeps a frozen old-model plan readable and refuses its execution after the V4.1 rebind', async () => {
    const store = await openLiveStore(roots.dataRoot);
    const legacyLaunch = liveBinding(CEILING);
    // Simulate a predecessor launcher creating the retained plan; the current launch type deliberately excludes V4.
    // @ts-expect-error historical launcher model, used only to construct provider-free compatibility input
    legacyLaunch.live.model = 'deepseek-v4-flash';
    store.baselineAnalysisLedger.bindLaunch(legacyLaunch);
    const { bookId } = await importSample1Book(store, roots.codeRoot, 'historical-model plan');
    await pinEditorialWorkspaceProfileRevision2(store, bookId);
    recordMissingCredentialConnection(store, 'historical-model metadata');
    let progress = store.createBaselineAnalysisPreparationWork(bookId, BASELINE_ANALYSIS_TASK_GOAL, null, launchPolicy);
    while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
    const oldPlan = progress.projection!;
    const authorized = store.authorizeBaselineAnalysis(bookId, oldPlan.taskIntent!.taskIntentId, oldPlan.planEnvelope!.digest);
    store.baselineAnalysisLedger.bindLaunch(liveBinding(CEILING));
    const retained = store.inspectBaselineAnalysis(bookId);
    expect(retained.providerResolutionPlan!.remoteBinding.modelId).toBe('deepseek-v4-flash');
    expect(retained.providerResolutionPlan!.executionRoute).toMatchObject({ model: 'deepseek-v4-flash' });
    expect(refusalCode(() => store.baselineAnalysisLedger.loadExecutionPlan(authorized.dispatchRunRecordId!)))
      .toBe('ANALYSIS_ROUTE_STALE');
  });
  it('refuses undispatched analysis kinds and non-direct origins before a plan or authorization is recorded', async () => {
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    // Current v24 admits factual review. Publication risk remains absent from its actual review rule.
    const category = reviewCategoryContractInput(reviewCategoryEntry('publication-risk')!);
    const definition = reviewCategoryKindDefinition(category);
    const undispatched = store.reviewCategoryLedger(definition);
    undispatched.bindLaunch(liveBinding(CEILING));
    expect(refusalCode(() => undispatched.prepare({ phase: 'start', bookId,
      goal: reviewCategoryModeGoal(category.label, 'review-first'), update: null, reconfirm: false, launchPolicy,
    }))).toBe('ANALYSIS_KIND_NOT_ADMITTED');
    expect(undispatched.inspect(bookId).taskIntent).toBeNull();
    // A plan another launch froze meets the same refusal at authorization and at admission, before either reads it.
    expect(refusalCode(() => undispatched.authorize(bookId, randomUUID(), prepared.planEnvelope!.digest))).toBe('ANALYSIS_KIND_NOT_ADMITTED');
    const calls: StubCall[] = [];
    const execution = owner(store, stubTransport({ calls, responses: new Map() }));
    try {
      expect(refusalCode(() => execution.admitAndDispatch(randomUUID(), undispatched))).toBe('EXECUTION_KIND_NOT_ADMITTED');
      expect(calls).toHaveLength(0);
    } finally {
      await execution.dispose();
    }
    expect(refusalCode(() => store.baselineAnalysisLedger.authorize(bookId, prepared.taskIntent!.taskIntentId,
      prepared.planEnvelope!.digest, 'now', { kind: 'default-execution-rule', ruleVersionId: randomUUID() })))
      .toBe('ANALYSIS_ORIGIN_NOT_ADMITTED');
    // Current v24 admits the enrolled-background origin. The existing missing-rule negative must bind that same denial
    // at authorization, rather than accidentally exercising the old launch-without-policy baseline-only default.
    store.baselineAnalysisLedger.bindLaunch({ ...liveBinding(CEILING), policy: withoutBackgroundRule(launchPolicy) });
    expect(refusalCode(() => store.baselineAnalysisLedger.authorize(bookId, prepared.taskIntent!.taskIntentId,
      prepared.planEnvelope!.digest, 'now', { kind: 'background-analysis-enrollment', enrollmentVersionId: randomUUID() })))
      .toBe('ANALYSIS_ORIGIN_NOT_ADMITTED');
    store.baselineAnalysisLedger.bindLaunch(liveBinding(CEILING));
    expect(store.inspectBaselineAnalysis(bookId).authorization).toBeNull();
    // A background preparation needs the enrolled-background rule (Issue #864): refused by its origin where the policy has none,
    // and under v14 let past the origin, to be refused only because the editor's own plan waits.
    const background = { enrollmentVersionId: randomUUID(), runBudgetCeiling: { kind: 'tokens' as const, maxTotalTokens: 1_000 } };
    expect(refusalCode(() => store.baselineAnalysisLedger.prepare({ phase: 'start', bookId,
      goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, reconfirm: false, launchPolicy: withoutBackgroundRule(launchPolicy), background,
    }))).toBe('ANALYSIS_ORIGIN_NOT_ADMITTED');
    expect(refusalCode(() => store.baselineAnalysisLedger.prepare({ phase: 'start', bookId,
      goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, reconfirm: false, launchPolicy, background,
    }))).toBe('ANALYSIS_TASK_PREPARED');
  });
  describe('a completed developer-live chain', () => {
    let calls: StubCall[];
    let prepared: BaselineAnalysisProjection;
    let settled: BaselineAnalysisProjection;

    beforeEach(async () => {
      const live = await liveScenario();
      ({ prepared, calls } = live);
      settled = await runLive(live.store, live.bookId, prepared, owner(live.store, stubTransport(live)));
    });

    it('freezes the selected live binding and composition in the plan', async () => {
      const provider = settled.providerResolutionPlan!;
      expect(provider.remoteBinding).toMatchObject({
        providerId: 'opencode-go',
        modelId: 'deepseek-v4.1-flash',
        credentialSlot: 'opencode-go',
        credentialReference: DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE,
        providerProcessing: { operationalScope: 'developer-live', version: DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, decision: 'eligible-only', authorizedLiveTransmissionCount: 'bounded-by-run' },
      });
      expect(provider.executionRoute).toEqual({ kind: 'opencode-go', model: 'deepseek-v4.1-flash', endpoint: OPENCODE_GO_ROUTE_PROFILE.endpoint });
      expect(provider.runBudgetCeiling).toEqual(CEILING);
      expect(settled.planEnvelope!.providerStatus).toBe('remote-eligible-developer-live');
      expect(settled.planEnvelope!.dispatchAllowed).toBe(true);

      expect(settled.planEnvelope!.compositionVersion).toBe(2);
      expect(describeComposition('opencode-go', 'deepseek-v4.1-flash', BASELINE_PROMPT_CONTRACT_DIGEST).digest).toBe(DEV_LIVE_COMPOSITION_DIGEST);
    });

    it('transmits every declared turn through the gate without tools or credential payloads', async () => {
      expect(calls).toHaveLength(FULL_CHAIN_TURNS);
      for (const call of calls) {
        expect(call.url).toBe('https://opencode.ai/zen/go/v1/chat/completions');
        expect(call.headers.authorization).toBe('Bearer placeholder-development-key');
        expect(call.headers['user-agent']).toBe(OPENCODE_GO_USER_AGENT);
        expect(call.headers[OPENCODE_GO_SESSION_HEADER]).toMatch(/^[0-9a-f-]{36}$/u);
        const body = JSON.parse(call.body) as Record<string, unknown>;
        expect(body.model).toBe('deepseek-v4.1-flash');
        expect(body).not.toHaveProperty('response_format');
        expect(body).not.toHaveProperty('thinking');
        expect(body).not.toHaveProperty('reasoning_effort');
        expect(body).not.toHaveProperty('tools');
        expect(JSON.stringify(body.messages)).not.toContain('tool_calls');
        expect(call.body).not.toContain('placeholder-development-key');
      }
    });

    it('assigns each turn its own technical Session under the execution binding', async () => {
      const sessionHeaders = calls.map((call) => call.headers[OPENCODE_GO_SESSION_HEADER]!);
      expect(new Set(sessionHeaders).size).toBe(FULL_CHAIN_TURNS);
      const attempt = settled.run!.attempt!;
      const spanSessions = attempt.spans.map((span) => span.harnessSessionId);
      expect(new Set(spanSessions).size).toBe(SAMPLE1_UNITS);
      expect(spanSessions).toEqual(sessionHeaders.slice(0, SAMPLE1_UNITS));
      expect(spanSessions).not.toContain(attempt.executionBinding!.harnessSessionId);
      expect(attempt.credentialReadinessCheck).toMatchObject({ slot: 'opencode-go', readiness: 'present', valueReleased: false });
    });

    it('closes the complete revision and accounts for reflection on the Run Report', async () => {
      const revision = settled.resultSetRevision!;
      expect(revision.adapterPin).toEqual({ route: 'opencode-go', model: 'deepseek-v4.1-flash', fixtureIdentity: null, fixtureSha256: null });
      expect(revision.policyPin).toEqual({
        operationalScope: 'developer-live', providerProcessingVersion: DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, activePolicySetVersion: ACTIVE_SET_VERSION, liveTransmissions: 'bounded-by-run',
      });
      expect(revision.usage.requests).toBe(FULL_CHAIN_TURNS - 1);
      expect(settled.taskOutcome!.report!.usagePerStage['run-report-reflection'].requests).toBe(1);
      expect(revision.gaps).toEqual([]);
      expect(revision.crossUnitReduction.state).toBe('closed');
      expect(revision.crossUnitFindings).toHaveLength(2);
      expect(revision.assuranceSample.state).toBe('closed');
      expect(revision.reducerClosure.stages.at(-1)?.stage).toBe('assurance-sampling');
      expect(settled.taskOutcome!.report!.ifRedone.state).toBe('closed');
      expect(settled.run!.state).toBe('completed');
    });

    it('records each transmitted turn as a named test item without payloads', async () => {
      const lines = await ledgerLines(cacheRoot);
      const currentUnitContract = clarificationPromptContractDigest(BASELINE_PROMPT_CONTRACT_DIGEST);
      expect(prepared.planEnvelope!.promptContractDigest).toBe(currentUnitContract);
      expect(lines.map((line) => line.promptContractDigest)).toEqual([
        ...Array.from({ length: SAMPLE1_UNITS }, () => currentUnitContract),
        BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST, ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST, RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST,
      ]);
      expect(lines.every((line) => line.taskPromptContractDigest === currentUnitContract)).toBe(true);
      expect(lines.map((line) => line.itemId)).toEqual(
        Array.from({ length: FULL_CHAIN_TURNS }, (_unused, index) => `S40/first-baseline/${index + 1}`),
      );
      expect(new Set(lines.map((line) => line.outcome))).toEqual(new Set(['transmitted']));
      for (const line of lines) {
        expect(JSON.stringify(line)).not.toContain('placeholder-development-key');
        expect(line).not.toHaveProperty('requestBody');
        expect(line).not.toHaveProperty('response');
        expect(line).not.toHaveProperty('kind');
      }
    });
  });

  describe('a policy authorizing reduction without sampling or reflection', () => {
    let calls: StubCall[];
    let settled: BaselineAnalysisProjection;

    beforeEach(async () => {
      const live = await liveScenario();
      ({ calls } = live);
      const { store, bookId, prepared } = live;
      const namesReductionOnly: LaunchPolicyProjection = {
        ...launchPolicy,
        providerProcessing: {
          ...launchPolicy.providerProcessing,
          crossUnitReductionAllowed: true,
          assuranceSamplingAllowed: false,
          runReportReflectionAllowed: false,
        },
      };
      const transport = stubTransport(live);
      settled = await runLive(store, bookId, prepared, owner(store, transport, CEILING, namesReductionOnly));
    });

    it('draws the sample but refuses its transmission without changing findings', async () => {
      expect(calls).toHaveLength(SAMPLE1_UNITS + 1);
      expect(calls.some((call) => call.body.includes('保证抽样'))).toBe(false);
      const revision = settled.resultSetRevision!;
      expect(revision.usage.requests).toBe(SAMPLE1_UNITS + 1);
      expect(revision.crossUnitReduction.state).toBe('closed');
      expect(revision.crossUnitFindings).toHaveLength(2);

      expect(revision.assuranceSample).toMatchObject({
        state: 'gap',
        size: 2,
        candidateCount: 2,
        dispositions: [],
        precision: [],
        usage: null,
        reason: '保证抽样未派发：当前 Provider Processing 策略仅授权单元数内的传输',
      });
      expect(revision.assuranceSample.seed).toMatch(/^[0-9a-f]{64}$/u);
      expect(revision.assurance.sampledPrecision).toBeNull();
      expect(revision.assurance.label).not.toContain('抽样');
      expect(revision.reducerClosure.stages.at(-1)).toEqual({ stage: 'assurance-sampling', state: 'closed-with-gaps', inputCount: 2 });
    });

    it('reports policy-bounded reflection without transmitting or charging for it', async () => {
      const revision = settled.resultSetRevision!;
      expect(calls.some((call) => (JSON.parse(call.body) as { messages: Array<{ role: string; content: string }> })
        .messages.findLast((message) => message.role === 'user')!.content.startsWith('运行反思 '))).toBe(false);
      const report = settled.taskOutcome!.report!;
      expect(report.ifRedone).toEqual({
        state: 'policy-bounded',
        items: [],
        reason: '运行反思未派发：当前 Provider Processing 策略仅授权单元数内的传输',
      });
      expect(report.usagePerStage['run-report-reflection']).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
      expect(runReportUsageReconciles(report, revision.usage)).toBe(true);
      expect(report.usagePerStage['cross-unit-reduction'].requests).toBe(1);
      expect(report.usagePerStage['assurance-sampling'].requests).toBe(0);
    });
  });

  it('answers what the Run is doing while a unit is in flight, and measures each step as it settles', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const held = heldTransport({ calls, responses, named });
    const execution = owner(store, held.transport);
    const authorized = store.authorizeBaselineAnalysis(bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
    const runRecordId = authorized.dispatchRunRecordId!;
    execution.admitAndDispatch(runRecordId);

    await held.arrived(0);
    const inFlight = execution.progressFor(runRecordId)!;
    expect(inFlight.currentUnitOrdinal).toBe(1);
    expect(inFlight.unitsSettled).toBe(0);
    expect(inFlight.completedAttempts).toBe(0);
    expect(inFlight.attemptState).toBe('awaiting-response');
    expect(inFlight.longestSettledUnitMs).toBeNull();
    expect(Number.isNaN(Date.parse(inFlight.currentUnitStartedAt!))).toBe(false);

    const executing = store.inspectBaselineAnalysis(bookId, (id) => execution.progressFor(id));
    expect(executing.run!.state).toBe('executing');
    const projected = executing.run!.progress!;
    expect(projected.lastTransitionAt).toBe(executing.run!.transitions[executing.run!.transitions.length - 1]!.recordedAt);
    expect(projected.attemptState).toBe('awaiting-response');
    expect(projected.currentUnitStartedAt).toBe(inFlight.currentUnitStartedAt);
    expect(JSON.stringify(projected)).not.toContain('分析单元');

    held.release(0);
    await held.arrived(1);
    const nextUnit = execution.progressFor(runRecordId)!;
    expect(nextUnit.currentUnitOrdinal).toBe(2);
    expect(nextUnit.unitsSettled).toBe(1);
    expect(nextUnit.completedAttempts).toBe(1);
    expect(nextUnit.longestSettledUnitMs).not.toBeNull();
    expect(nextUnit.longestSettledUnitMs!).toBeGreaterThanOrEqual(0);
    expect(nextUnit.currentUnitStartedAt).not.toBe(inFlight.currentUnitStartedAt);
    expect(nextUnit.attemptState).toBe('awaiting-response');

    for (let index = 1; index < FULL_CHAIN_TURNS; index += 1) held.release(index);
    await execution.whenIdle();

    const settled = store.inspectBaselineAnalysis(bookId, (id) => execution.progressFor(id));
    expect(settled.run!.state).toBe('completed');
    expect(settled.run!.progress).toBeNull();
    expect(execution.progressFor(runRecordId)).toBeNull();
    expect(calls).toHaveLength(FULL_CHAIN_TURNS);
    await store.close();
  });

  it('cancels a paused Run into the partial revision of what it kept though the credential is gone, sending nothing more (Issue #422, S76b)', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const held = heldTransport({ calls, responses, named });
    let credential: string | null = 'placeholder-development-key';
    const execution = new BaselineAnalysisExecutionOwner({
      requestGovernor,
      ledger: store.baselineAnalysisLedger,
      launchPolicy,
      fixture: null,
      secretResolver: { resolve: async () => credential },
      developerLive: { launch: { runBudgetCeiling: CEILING, providerCacheRoot: cacheRoot, validation: VALIDATION }, nativeFetch: held.transport },
    });
    const taskIntentId = prepared.taskIntent!.taskIntentId;
    const runRecordId = store.authorizeBaselineAnalysis(bookId, taskIntentId, prepared.planEnvelope!.digest).dispatchRunRecordId!;
    execution.admitAndDispatch(runRecordId);
    held.release(0);
    held.release(1);
    await held.arrived(2);
    // 暂停 while unit 3 is out: it finishes and is kept, and the Run waits.
    store.requestBaselineAnalysisPause(bookId, taskIntentId);
    execution.pauseRun(runRecordId, store.baselineAnalysisLedger);
    held.release(2);
    await execution.whenIdle();
    expect(store.inspectBaselineAnalysis(bookId, () => null).state).toBe('paused');
    expect(calls).toHaveLength(3);
    // The credential is gone. A cancellation sends nothing, so it needs none: the three kept ranges become the revision.
    credential = null;
    store.requestBaselineAnalysisCancel(bookId, taskIntentId);
    expect(execution.cancelRun(runRecordId, store.baselineAnalysisLedger)).toBe('stopping');
    await execution.whenIdle();
    const cancelled = store.inspectBaselineAnalysis(bookId, () => null);
    expect(cancelled.state).toBe('cancelled');
    expect(cancelled.taskOutcome?.classification).toBe('cancelled');
    expect(cancelled.resultSetRevision?.coverage.unitsClosed).toBe(3);
    expect(calls).toHaveLength(3);
    await store.close();
  });

  it('replays an identical request from the cache without transmitting', async () => {
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    const firstCalls: StubCall[] = [];
    const { units: responses, named } = await unitAnswers(prepared);
    await runLive(store, bookId, prepared, owner(store, stubTransport({ calls: firstCalls, responses, named })));
    expect(firstCalls).toHaveLength(FULL_CHAIN_TURNS);

    // `重新分析全书` over an unedited manuscript recomputes every unit from the same Coverage Manifest,
    // so every turn's message — and therefore every canonical request body — is byte-identical to the
    // first Run's. Every one replays from the cache and the transport is never called again.
    let progress = store.createBaselineAnalysisPreparationWork(
      bookId, BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'reanalyze-book', selectedRange: null }, launchPolicy,
    );
    while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
    const again = progress.projection!;
    expect(again.update!.reusePlan!.counts.recomputed).toBe(SAMPLE1_UNITS);
    const secondCalls: StubCall[] = [];
    const settled = await runLive(store, bookId, again, owner(store, stubTransport({ calls: secondCalls, responses, named })));

    expect(settled.run!.state).toBe('completed');
    expect(settled.resultSetRevision!.usage.requests).toBe(FULL_CHAIN_TURNS - 1);
    // A replay sends nothing and incurs nothing (Issue #808): the Run counts no tokens for its replayed turns, and the ledger
    // keeps what each capture originally recorded beside it.
    expect(settled.resultSetRevision!.usage.inputTokens + settled.resultSetRevision!.usage.outputTokens).toBe(0);

    // The reduction and sampling turns are byte-identical to the first Run's and replay from the
    // cache. The reflection's different Run identity/accounting and task mode do not justify paying
    // for the same validation stage again; it records a gap and points to the existing evidence.
    expect(secondCalls).toHaveLength(0);

    const lines = await ledgerLines(cacheRoot);
    expect(lines.filter((line) => line.outcome === 'transmitted')).toHaveLength(FULL_CHAIN_TURNS);
    expect(lines.filter((line) => line.outcome === 'replayed')).toHaveLength(FULL_CHAIN_TURNS - 1);
    for (const line of lines.filter((candidate) => candidate.outcome === 'replayed')) {
      expect(line.incurredUsage).toEqual({ inputTokens: 0, outputTokens: 0 });
      expect(line.usage).not.toBeNull();
      expect(line.validation).toMatchObject({ family: 'baseline-analysis', case: 'sample1-whole-book', decision: 'exact-replay' });
    }
    // The replayed calls are named under their own Task mode, numbered from one.
    expect(lines.slice(FULL_CHAIN_TURNS).map((line) => line.itemId)).toEqual(
      Array.from({ length: FULL_CHAIN_TURNS }, (_unused, index) => `S40/reanalyze-book/${index + 1}`),
    );
    expect(lines.at(-1)).toMatchObject({ outcome: 'refused', status: null, validation: { refusal: 'PROVIDER_VALIDATION_SIMILAR_EVIDENCE' } });
    await store.close();
  });

  // Issue #865: a model question and the answer turn that follows it are two requests with their own cache identities; a rerun
  // that asks and is answered the same way replays both, and the transport is never called again.
  it('replays a model question and its answer turn from the cache, each under its own identity (Issue #865)', async () => {
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    const { units: responses, named } = await unitAnswers(prepared);
    const question = JSON.stringify({ question: '本范围按哪个阅读重点处理？', options: ['人物', '事件'], freeTextAllowed: true });
    const asking = (calls: StubCall[]): typeof fetch => {
      const inner = stubTransport({ calls, responses, named }) as unknown as (url: string, init: { headers: Record<string, string>; body: string }) => Promise<unknown>;
      return (async (url: string, init: { headers: Record<string, string>; body: string }) => {
        const text = (JSON.parse(init.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content;
        if (!/^分析单元 1\//u.test(text) || text.includes('澄清回答 /2')) return inner(url, init);
        calls.push({ url, headers: { ...init.headers }, body: init.body });
        return { status: 200, json: async () => ({ choices: [{ message: { content: question } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) };
      }) as unknown as typeof fetch;
    };
    const answered = async (plan: BaselineAnalysisProjection, calls: StubCall[]): Promise<BaselineAnalysisProjection> => {
      const execution = owner(store, asking(calls));
      const waiting = await runLive(store, bookId, plan, execution);
      expect(waiting.run!.state).toBe('awaiting-clarification');
      const taskIntentId = plan.taskIntent!.taskIntentId;
      const card = store.inspectTaskPlan({ bookId, kind: 'baseline-analysis', ref: taskIntentId }).clarifications.find((entry) => entry.origin === 'model')!;
      store.answerBaselineAnalysisClarification({ bookId, taskIntentId, requestId: card.requestId, optionId: 'model-option-0', note: null });
      execution.continueAnswered(waiting.run!.runRecordId);
      await execution.whenIdle();
      return store.inspectBaselineAnalysis(bookId, () => null);
    };
    const firstCalls: StubCall[] = [];
    expect((await answered(prepared, firstCalls)).run!.state).toBe('completed');
    expect(firstCalls).toHaveLength(FULL_CHAIN_TURNS + 1);

    let progress = store.createBaselineAnalysisPreparationWork(
      bookId, BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'reanalyze-book', selectedRange: null }, launchPolicy,
    );
    while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
    const secondCalls: StubCall[] = [];
    const second = await answered(progress.projection!, secondCalls);
    expect(second.run!.state).toBe('completed');
    expect(second.resultSetRevision!.coverage.unitsClosed).toBe(SAMPLE1_UNITS);
    expect(secondCalls).toHaveLength(0);

    const lines = await ledgerLines(cacheRoot);
    const line = (outcome: string, step: string) => lines.find((entry) => entry.outcome === outcome && (entry.validation as { step: string }).step === step);
    const asked = line('transmitted', 'first-baseline/unit-1');
    const answer = line('transmitted', 'first-baseline/unit-1-clarification-answer');
    expect(asked).toBeDefined();
    expect(answer).toBeDefined();
    expect(answer!.requestDigest).not.toBe(asked!.requestDigest);
    expect(answer!.cacheKey).not.toBe(asked!.cacheKey);
    expect(line('replayed', 'reanalyze-book/unit-1')).toMatchObject({ cacheKey: asked!.cacheKey });
    expect(line('replayed', 'reanalyze-book/unit-1-clarification-answer')).toMatchObject({ cacheKey: answer!.cacheKey });
    await store.close();
  });

  // ADR 0089 · Issue #808: the development checks apply to development validation only. A live Run outside it is business —
  // the same user Task asked twice reaches the transport twice — and the developer cache and ledger are neither read nor written.
  it('sends every model step of two identical business Tasks to the transport and never touches the developer cache or ledger', async () => {
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    const { units: responses, named } = await unitAnswers(prepared);
    const firstCalls: StubCall[] = [];
    const first = await runLive(store, bookId, prepared, owner(store, stubTransport({ calls: firstCalls, responses, named }), CEILING, launchPolicy, null));
    expect(first.run!.state).toBe('completed');
    expect(firstCalls).toHaveLength(FULL_CHAIN_TURNS);
    let progress = store.createBaselineAnalysisPreparationWork(
      bookId, BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'reanalyze-book', selectedRange: null }, launchPolicy,
    );
    while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
    const secondCalls: StubCall[] = [];
    const second = await runLive(store, bookId, progress.projection!, owner(store, stubTransport({ calls: secondCalls, responses, named }), CEILING, launchPolicy, null));
    expect(second.run!.state).toBe('completed');
    // Byte-identical unit, reduction and sampling requests, every one sent again: no replay, no refusal, no substitution.
    expect(secondCalls).toHaveLength(FULL_CHAIN_TURNS);
    expect(secondCalls.slice(0, SAMPLE1_UNITS).map((call) => call.body)).toEqual(firstCalls.slice(0, SAMPLE1_UNITS).map((call) => call.body));
    expect(second.resultSetRevision!.usage.inputTokens).toBeGreaterThan(0);
    expect(await readdir(cacheRoot)).toEqual([]);
    await store.close();
  });

  /** One completed live chain over sample1, then the same manuscript imported again as another Book, its plan frozen. */
  async function capturedThenReimported() {
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    const { units: responses, named } = await unitAnswers(prepared);
    const firstCalls: StubCall[] = [];
    await runLive(store, bookId, prepared, owner(store, stubTransport({ calls: firstCalls, responses, named })));
    expect(firstCalls).toHaveLength(FULL_CHAIN_TURNS);
    const reimported = await importSample1Book(store, roots.codeRoot, 'developer-live sample1');
    await pinEditorialWorkspaceProfileRevision2(store, reimported.bookId);
    let progress = store.createBaselineAnalysisPreparationWork(reimported.bookId, BASELINE_ANALYSIS_TASK_GOAL, null, launchPolicy);
    while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
    return { store, first: prepared, bookId: reimported.bookId, prepared: progress.projection!, responses, named };
  }
  const blockIdsOf = (projection: BaselineAnalysisProjection) => new Set(projection.coverageManifest!.units.flatMap((unit) => [...unit.blockIds, ...unit.overlapBlockIds]));
  /** Send claims only: an `item-…` file is the reservation every replay and refusal numbers its line with. */
  const sendClaims = async () => (await readdir(join(cacheRoot, 'claims'))).filter((name) => !name.startsWith('item-'));
  /**
   * How each turn after the first chain was answered. The reflection reads this Run's own accounting — its replays, not the
   * first Run's sends — so it is another question: similar evidence refuses it and nothing is sent.
   */
  const answeredAfterFirstChain = async () => (await ledgerLines(cacheRoot)).slice(FULL_CHAIN_TURNS).filter((line) => line.validation !== undefined).map((line) => {
    const validation = line.validation as { step: string; decision: string; refusal?: string };
    return [validation.step.replace(/^[^/]+\//u, ''), validation.refusal ?? validation.decision];
  });
  const REPLAYED_CHAIN = [
    ...Array.from({ length: SAMPLE1_UNITS }, (_unused, index) => [`unit-${index + 1}`, 'identity-replay']),
    ['reduction', 'exact-replay'], ['sampling-1-unit-1', 'identity-replay'], ['reflection', 'PROVIDER_VALIDATION_SIMILAR_EVIDENCE'],
  ];

  it('answers a fresh import of the same manuscript from the first import\'s captures, mapped onto its own blocks (Issue #1585)', async () => {
    const { store, first, bookId, prepared, responses, named } = await capturedThenReimported();
    const claims = await sendClaims();
    // Every block identity is new, so no request is byte-identical; each asks what the first import already answered.
    const calls: StubCall[] = [];
    const replayed = await runLive(store, bookId, prepared, owner(store, stubTransport({ calls, responses, named })));
    expect(calls).toHaveLength(0);
    expect(replayed.run?.state).toBe('completed');
    expect(await sendClaims()).toEqual(claims);
    expect(await answeredAfterFirstChain()).toEqual(REPLAYED_CHAIN);
    // Each replay names one capture of the first import, keeps its capture time and original usage, and incurred nothing.
    const lines = await ledgerLines(cacheRoot);
    for (const line of lines.slice(FULL_CHAIN_TURNS).filter((entry) => entry.outcome === 'replayed')) {
      const capture = lines.slice(0, FULL_CHAIN_TURNS).find((entry) => entry.itemId === (line.validation as { evidence: string[] }).evidence[0]);
      expect(capture).toMatchObject({ outcome: 'transmitted', usage: line.usage });
      expect(line).toMatchObject({ capturedAt: expect.any(String), incurredUsage: { inputTokens: 0, outputTokens: 0 } });
    }
    // The reflection's refusal sent nothing and incurred nothing.
    const refused = lines.slice(FULL_CHAIN_TURNS).filter((entry) => entry.outcome === 'refused');
    expect(refused).toHaveLength(1);
    for (const line of refused) expect(line).toMatchObject({ status: null, usage: null, incurredUsage: { inputTokens: 0, outputTokens: 0 } });
    // The kept unit results cite the fresh Book's blocks only.
    const own = blockIdsOf(prepared);
    const earlier = blockIdsOf(first);
    const cited = store.baselineAnalysisLedger.unitCheckpoints(replayed.run!.runRecordId)
      .flatMap((checkpoint) => [...JSON.stringify(checkpoint.result).matchAll(/blk_[0-9a-f]{24}/gu)].map((match) => match[0]));
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.every((id) => own.has(id) && !earlier.has(id))).toBe(true);
    await store.close();
  });

  it('never replays by identity for an ordinary business Task, even with the evidence present (Issue #1585)', async () => {
    const { store, bookId, prepared, responses, named } = await capturedThenReimported();
    const before = await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8');
    const calls: StubCall[] = [];
    const business = await runLive(store, bookId, prepared, owner(store, stubTransport({ calls, responses, named }), CEILING, launchPolicy, null));
    expect(business.run?.state).toBe('completed');
    expect(calls).toHaveLength(FULL_CHAIN_TURNS);
    expect(await readFile(join(cacheRoot, PROVIDER_LEDGER_FILE), 'utf8')).toBe(before);
    await store.close();
  });

  /**
   * The fresh import's Run paused with unit 3 in flight. This case retires the first import's unit-3 capture, so units 1–2 replay
   * and unit 3 is the one turn sent: the pause lands between replayed units.
   */
  async function pausedAmongReplays() {
    const scenario = await capturedThenReimported();
    const { store, bookId, prepared, responses, named } = scenario;
    const cache = new ProviderResultCache(cacheRoot);
    await cache.open();
    await cache.invalidate({ itemId: 'S40/first-baseline/3' }, 'test-retired-unit');
    const calls: StubCall[] = [];
    const held = heldTransport({ calls, responses, named });
    const taskIntentId = prepared.taskIntent!.taskIntentId;
    const runRecordId = store.authorizeBaselineAnalysis(bookId, taskIntentId, prepared.planEnvelope!.digest).dispatchRunRecordId!;
    const execution = owner(store, held.transport);
    execution.admitAndDispatch(runRecordId);
    await held.arrived(0);
    store.requestBaselineAnalysisPause(bookId, taskIntentId);
    execution.pauseRun(runRecordId);
    held.release(0);
    await execution.whenIdle();
    expect(store.inspectBaselineAnalysis(bookId, () => null).state).toBe('paused');
    expect(store.baselineAnalysisLedger.unitCheckpoints(runRecordId)).toHaveLength(3);
    expect(calls).toHaveLength(1);
    return { ...scenario, calls, taskIntentId, runRecordId, execution };
  }
  /** The chain as {@link REPLAYED_CHAIN} answers it, with unit 3 answered as `unit3` says. */
  const chainWithUnit3 = (unit3: string) => REPLAYED_CHAIN.map(([step, answer]) => [step, step === 'unit-3' ? unit3 : answer]);

  it('pauses among replayed units, survives a service restart, and resumes without a send, a claim or a repeated line (Issue #1585)', async () => {
    const { store, bookId, responses, named, calls, runRecordId, execution } = await pausedAmongReplays();
    const claims = await sendClaims();
    await execution.dispose();
    await store.close();
    const restarted = await openLiveStore(roots.dataRoot);
    const resumed = owner(restarted, stubTransport({ calls, responses, named }));
    resumed.admitAndDispatch(runRecordId, restarted.baselineAnalysisLedger, { resume: true });
    await resumed.whenIdle();
    expect(restarted.inspectBaselineAnalysis(bookId, () => null).run?.state).toBe('completed');
    expect(calls).toHaveLength(1);
    expect(await sendClaims()).toEqual(claims);
    // Each turn was answered once, in order: the pause and the restart repeat none.
    expect(await answeredAfterFirstChain()).toEqual(chainWithUnit3('first-capture'));
    await resumed.dispose();
    await restarted.close();
  });

  it('cancels a chain partway through its replayed units and relaunches it from the captures, sending nothing (Issue #1585)', async () => {
    const { store, bookId, responses, named, calls, taskIntentId, runRecordId, execution } = await pausedAmongReplays();
    const claims = await sendClaims();
    store.requestBaselineAnalysisCancel(bookId, taskIntentId);
    execution.cancelRun(runRecordId, store.baselineAnalysisLedger);
    await execution.whenIdle();
    expect(store.inspectBaselineAnalysis(bookId, () => null).state).toBe('cancelled');
    const cancelled = (await answeredAfterFirstChain()).length;
    expect(await answeredAfterFirstChain()).toEqual(chainWithUnit3('first-capture').slice(0, 3));
    // The cancelled Run kept its three ranges as a revision, so the relaunch is a new whole-book Task over it.
    let progress = store.createBaselineAnalysisPreparationWork(
      bookId, BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'reanalyze-book', selectedRange: null }, launchPolicy,
    );
    while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
    const relaunched = await runLive(store, bookId, progress.projection!, owner(store, stubTransport({ calls, responses, named })));
    expect(relaunched.run?.state).toBe('completed');
    expect(calls).toHaveLength(1);
    expect(await sendClaims()).toEqual(claims);
    // The relaunch answers its whole chain from the captures: unit 3 from the cancelled Run's own; no line repeats an item.
    expect((await answeredAfterFirstChain()).slice(cancelled)).toEqual(chainWithUnit3('exact-replay'));
    const lines = await ledgerLines(cacheRoot);
    expect(new Set(lines.map((line) => line.itemId)).size).toBe(lines.length);
    await execution.dispose();
    await store.close();
  });

  it('refuses a repeated test item id unless the ledger marked it stale', async () => {
    const cache = new ProviderResultCache(cacheRoot);
    await cache.open();
    const line = {
      itemId: 'S40/smoke/1',
      purpose: 'smoke',
      model: 'deepseek-v4.1-flash',
      promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST,
      requestDigest: providerRequestDigest('{"model":"deepseek-v4.1-flash"}'),
      outcome: 'transmitted' as const,
      status: 200,
      usage: { inputTokens: 1, outputTokens: 1 },
      recordedAt: new Date().toISOString(),
    };
    await cache.record(line);
    expect(refusalCode(() => cache.claimItem('S40/smoke/1'))).toBe('PROVIDER_TEST_ITEM_REPEATED');
    // The ledger numbers the next item past the highest it already carries.
    expect(cache.nextItemId('smoke')).toBe('S40/smoke/2');
    expect(refusalCode(() => cache.claimItem('S40/smoke/2'))).toBe('no-throw');
    expect(refusalCode(() => cache.claimItem('smoke/1'))).toBe('PROVIDER_TEST_ITEM_INVALID');
    expect(refusalCode(() => cache.claimItem('S41/smoke/1'))).toBe('PROVIDER_TEST_ITEM_INVALID');

    // An item whose every line is stale may run live again: that is the deliberate act. Marking one
    // of several lines stale is not enough, so `S40/smoke/1` stays reserved by its live line.
    await cache.record({ ...line, itemId: 'S40/smoke/9', stale: true });
    expect(refusalCode(() => cache.claimItem('S40/smoke/9'))).toBe('no-throw');
    await cache.record({ ...line, stale: true, outcome: 'failed', status: null, usage: null });
    expect(refusalCode(() => cache.claimItem('S40/smoke/1'))).toBe('PROVIDER_TEST_ITEM_REPEATED');

    // A fresh reader sees exactly the lines that were appended, in order.
    const fresh = new ProviderResultCache(cacheRoot);
    await fresh.open();
    expect(fresh.lines.filter(isItemLine).map((entry) => entry.itemId)).toEqual(['S40/smoke/1', 'S40/smoke/9', 'S40/smoke/1']);
    expect(fresh.nextItemId('smoke')).toBe('S40/smoke/10');
  });

  it('records an empty answer as its own outcome instead of handing the contract an empty string', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const execution = owner(store, stubTransport({
      calls,
      responses,
      named,
      // The shape the first live Run produced for three of its eight units (#306, #307): the declared
      // answer channel present and empty, beside a reasoning channel that had content. Before the
      // normalization boundary existed this reached `parseUnitResult` as `''`, whose only reading of
      // an empty string is `not-json` — a model reported as having broken the contract when what it
      // actually did was answer with nothing.
      override: (ordinal) => ordinal !== 2 ? null : {
        status: 200,
        body: {
          choices: [{ message: { content: '', reasoning_content: '合成推理内容。' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: 60 },
        },
      },
    }));
    const settled = await runLive(store, bookId, prepared, execution);

    expect(settled.run!.state).toBe('completed-with-gaps');
    const gaps = settled.resultSetRevision!.gaps;
    expect(gaps.map((entry) => entry.unitOrdinal)).toEqual([2]);
    expect(gaps[0]!.code).toBe('contract-invalid');
    // What an editor actually reads: what came back, and whether re-running this unit is likely to help.
    expect(gaps[0]!.reason).toBe(
      '模型完成了推理，但没有给出答案：答案通道为空，推理通道有内容。这不是稿件或契约的问题；重新分析本单元通常会得到结果。',
    );
    // The mislabel this replaces: an empty answer is not a model that produced something unparseable.
    expect(gaps[0]!.reason).not.toContain('不是 JSON');
    // The Run continues and the empty unit's usage still counts: nothing about it is a failure. The
    // seven closed units form a reduction request the fixture cannot key, and the report reflection
    // is the chain's last turn; neither is a unit transmission.
    expect(settled.resultSetRevision!.coverage.unitsClosed).toBe(SAMPLE1_UNITS - 1);
    expect(calls).toHaveLength(SAMPLE1_UNITS + 2);
    await store.close();
  });

  describe('a Run stopped at its 100-token ceiling', () => {
    let store: EditorialStore;
    let bookId: string;
    let calls: StubCall[];
    let settled: BaselineAnalysisProjection;

    beforeEach(async () => {
      calls = [];
      const ceiling: Ceiling = { kind: 'tokens', maxTotalTokens: 100 };
      const live = await prepareLive(roots.dataRoot, ceiling);
      ({ store, bookId } = live);
      const { prepared } = live;
      const { units: responses } = await unitAnswers(prepared, { inputTokens: 60, outputTokens: 40 });
      const execution = owner(store, stubTransport({ calls, responses }), ceiling);
      settled = await runLive(store, bookId, prepared, execution);
    });

    it('preserves the partial revision and offers redo at the launch ceiling', async () => {
      expect(calls).toHaveLength(1);
      expect(settled.run!.state).toBe('interrupted');
      expect(settled.taskOutcome!.classification).toBe('interrupted');
      expect(settled.taskOutcome!.safeNextAction).toContain('--run-budget-ceiling');
      expect(settled.taskOutcome!.safeNextAction).not.toContain('账户限额');
      const budgetItem = store.inspectGlobalAttention(() => null, false).groups.flatMap((group) => group.items)
        .find((entry) => entry.state === 'analysis-budget-reached');
      expect(budgetItem).toMatchObject({ nextStep: 'redo', target: { kind: 'analysis-plan', bookId } });
      const revision = settled.resultSetRevision!;
      expect(revision.coverage.unitsTotal).toBe(SAMPLE1_UNITS);
      expect(revision.coverage.unitsClosed).toBe(1);
      expect(revision.usage.inputTokens + revision.usage.outputTokens).toBe(100);
    });

    it('reports the paid unit and the stages and ranges it never attempted', async () => {
      const revision = settled.resultSetRevision!;
      const report = settled.taskOutcome!.report!;
      expect(settled.taskOutcome!.reportAbsentReason).toBeNull();
      expect(report.classification).toBe('interrupted');
      expect(runReportUsageReconciles(report, revision.usage)).toBe(true);
      expect(report.usagePerStage.units).toEqual({ requests: 1, inputTokens: 60, outputTokens: 40 });
      expect(report.usagePerStage['cross-unit-reduction']).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
      expect(report.usagePerStage['assurance-sampling']).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
      expect(report.units).toEqual({ submitted: SAMPLE1_UNITS, reused: 0, recomputed: SAMPLE1_UNITS, gaps: SAMPLE1_UNITS - 1, retried: 0 });
      expect(report.failures).toEqual(revision.gaps.map((entry) => ({ stage: 'units', code: entry.code, reason: entry.reason })));
      expect(report.unitRows.filter((row) => row.gapCode === 'not-attempted')).toHaveLength(SAMPLE1_UNITS - 1);
      expect(report.unitRows[0]).toMatchObject({ unitOrdinal: 1, state: 'closed', attempts: 1, usage: { inputTokens: 60, outputTokens: 40 } });
      expect(report.stages.map((stage) => [stage.stage, stage.state])).toEqual([
        ['units', 'closed-with-gaps'], ['cross-unit-reduction', 'not-run'], ['assurance-sampling', 'not-run'], ['reduction', 'closed'],
      ]);
      expect(report.stages[1]!.wallMs).toBeNull();
      expect(report.stages[2]!.wallMs).toBeNull();
      expect(report.ifRedone.state).toBe('not-run');
      expect(report.ifRedone.items).toEqual([]);
    });
  });

  // With no explicit ceiling, the frozen manifest sizes the policy default (ADR 0070, ADR 0079 §2.3).
  it('freezes the per-frozen-unit default into the total this frozen manifest sizes', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario(POLICY_DEFAULT_CEILING);
    const settled = await runLive(store, bookId, prepared, owner(store, stubTransport({ calls, responses, named }), POLICY_DEFAULT_CEILING));

    // The total follows this manifest's unit count.
    const unitCount = settled.coverageManifest!.units.length;
    expect(unitCount).toBe(SAMPLE1_UNITS);
    expect(settled.providerResolutionPlan!.runBudgetCeiling).toEqual({
      kind: 'tokens',
      maxTotalTokens: DEVELOPER_LIVE_POLICY_BINDING.defaultRunBudgetCeilingTokensPerFrozenUnit * unitCount,
    });
    // The plan carries a total, never the formula: the ceiling the gate reads can hold no unit count.
    expect(settled.providerResolutionPlan!.runBudgetCeiling).not.toHaveProperty('tokensPerFrozenUnit');

    // Every surface names the same resolved total.
    const resolved = `任务运行预算上限 ${DEVELOPER_LIVE_POLICY_BINDING.defaultRunBudgetCeilingTokensPerFrozenUnit * unitCount} tokens`;
    expect(settled.namedNonEffects.find((statement) => statement.includes('Provider Processing'))).toContain(resolved);
    expect(settled.updateControls!.providerConsequence).toContain(resolved);
    expect(calls).toHaveLength(FULL_CHAIN_TURNS);
    expect(settled.run!.state).toBe('completed');
    await store.close();
  });

  describe('launch ceiling changes on a frozen plan', () => {
    const OTHER: Ceiling = { kind: 'tokens', maxTotalTokens: 250_000 };
    const THIRD: Ceiling = { kind: 'tokens', maxTotalTokens: 125_000 };
    let store: EditorialStore;
    let bookId: string;
    let prepared: BaselineAnalysisProjection;

    beforeEach(async () => {
      ({ store, bookId, prepared } = await prepareLive(roots.dataRoot));
    });

    function prepareAgain(reconfirm: boolean): BaselineAnalysisProjection {
      const result = store.createBaselineAnalysisPreparationWork(bookId, prepared.taskIntent!.goal, null, launchPolicy, reconfirm);
      expect(result.done).toBe(true);
      return result.projection!;
    }

    function rebindCeiling(): BaselineAnalysisProjection {
      store.baselineAnalysisLedger.bindLaunch(liveBinding(OTHER));
      return store.inspectBaselineAnalysis(bookId);
    }

    it('keeps the frozen ceiling launch-owned and refuses a plan edit of it', async () => {
      expect(prepared.providerResolutionPlan!.runBudgetCeiling).toEqual(CEILING);
      expect(prepared.planVersion!.materialInputs.runBudgetCeiling).toEqual(CEILING);
      expect(prepared.planVersion!.materialInputs.expectedOutcome).toBe(prepared.taskIntent!.expectedOutcome);
      expect(prepared.planVersion!.materialInputs.outboundDataCategory).toBe('public-or-synthetic');
      expect(prepared.actions).toEqual({ canPrepare: false, canAuthorize: true, canReconfirmPlan: false });
      const taskIntentId = prepared.taskIntent!.taskIntentId;
      expect(store.inspectTaskPlan({ bookId, kind: 'baseline-analysis', ref: taskIntentId }).edit.budget)
        .toEqual({ ceiling: CEILING, settable: false, reason: PLAN_CEILING_LAUNCH_REASON });
      expect(() => store.editBaselineAnalysisPlan({
        bookId, taskIntentId, planEnvelopeDigest: prepared.planEnvelope!.digest, removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 1000 },
      })).toThrowError(expect.objectContaining({ code: 'ANALYSIS_PLAN_EDIT_INVALID', message: PLAN_CEILING_LAUNCH_REASON }));
    });

    it('suspends authorization when inspection detects another launch ceiling', async () => {
      const drifted = rebindCeiling();
      const live = drifted.planRevision!;
      expect(live).toMatchObject({ planRevisionId: null, trigger: 'inspect', detectedAt: null, state: 'pending', resolved: false, supersedes: [], priorOrdinal: 1 });
      expect(live.changedFields).toEqual(['runBudgetCeiling']);
      expect(live.diff).toEqual([{ field: 'runBudgetCeiling', label: expect.any(String), prior: CEILING, proposed: OTHER, materiality: 'material' }]);
      expect(drifted.planVersion).toMatchObject({ ordinal: 1, state: 'superseded' });
      expect(drifted.actions).toEqual({ canPrepare: false, canAuthorize: false, canReconfirmPlan: true });
    });

    it('never offers the ceiling in a plan frozen under developer-live once the launch is rebound to ordinary production', async () => {
      const taskIntentId = prepared.taskIntent!.taskIntentId;
      store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy: launchPolicy, live: null });
      // The rebinding moves the plan's key content, so it is drifted and the gate refuses before the ceiling is read.
      expect(store.inspectBaselineAnalysis(bookId).planRevision?.state).toBe('pending');
      expect(store.inspectTaskPlan({ bookId, kind: 'baseline-analysis', ref: taskIntentId }).edit.budget)
        .toEqual({ ceiling: CEILING, settable: false, reason: PLAN_EDIT_DRIFT_REASON });
      expect(() => store.editBaselineAnalysisPlan({
        bookId, taskIntentId, planEnvelopeDigest: prepared.planEnvelope!.digest, removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 1000 },
      })).toThrowError(expect.objectContaining({ code: 'ANALYSIS_PLAN_REVISION_PENDING' }));
    });

    it('reconfirms the detected ceiling as a new authorizable plan version', async () => {
      const live = rebindCeiling().planRevision!;
      const reconfirmed = prepareAgain(true);
      expect(reconfirmed.planVersion).toMatchObject({ ordinal: 2, state: 'current' });
      expect(reconfirmed.providerResolutionPlan!.runBudgetCeiling).toEqual(OTHER);
      expect(reconfirmed.planVersion!.materialInputs.runBudgetCeiling).toEqual(OTHER);
      expect(reconfirmed.planRevisions).toHaveLength(1);
      expect(reconfirmed.planRevisions[0]).toMatchObject({ trigger: 'inspect', state: 'resolved', resolved: true, priorOrdinal: 1, nextOrdinal: 2 });
      expect(reconfirmed.planRevisions[0]!.detectedAt).not.toBeNull();
      expect(reconfirmed.planRevisions[0]!.diff).toEqual(live.diff);
      expect(reconfirmed.planRevision).toBeNull();
      expect(reconfirmed.actions).toEqual({ canPrepare: false, canAuthorize: true, canReconfirmPlan: false });
    });

    it('restores version two when the launch returns to its frozen ceiling', async () => {
      rebindCeiling();
      const reconfirmed = prepareAgain(true);
      store.baselineAnalysisLedger.bindLaunch(liveBinding(THIRD));
      const secondDrift = prepareAgain(false);
      const pending = secondDrift.planRevision!;
      expect(pending).toMatchObject({ trigger: 'prepare', state: 'pending', resolved: false, priorOrdinal: 2, supersedes: [] });
      expect(pending.changedFields).toEqual(['runBudgetCeiling']);
      expect(secondDrift.actions.canAuthorize).toBe(false);

      store.baselineAnalysisLedger.bindLaunch(liveBinding(OTHER));
      const reverted = prepareAgain(false);
      expect(reverted.planRevisions).toHaveLength(3);
      expect(reverted.planRevisions.map((entry) => entry.state)).toEqual(['resolved', 'superseded', 'reverted']);
      expect(reverted.planRevisions[2]).toMatchObject({ trigger: 'prepare', priorOrdinal: 2, nextOrdinal: 2, supersedes: [pending.planRevisionId] });
      expect(reverted.planRevisions[2]!.diff).toEqual([{ field: 'runBudgetCeiling', label: expect.any(String), prior: THIRD, proposed: OTHER, materiality: 'material' }]);
      expect(reverted.planVersions.map((version) => [version.ordinal, version.state])).toEqual([[1, 'superseded'], [2, 'current']]);
      expect(reverted.planEnvelope!.digest).toBe(reconfirmed.planEnvelope!.digest);
      expect(reverted.planRevision).toBeNull();
      expect(reverted.actions).toEqual({ canPrepare: false, canAuthorize: true, canReconfirmPlan: false });
    });
  });

  /**
   * The same bound default, against a Run whose first unit alone spends more than the resolved total.
   * The ceiling is a precondition of the transmit decision, so the second unit never forms a request:
   * the Run stops, names `run-budget-ceiling-reached`, and transmits nothing further.
   */
  it('stops at the resolved per-frozen-unit ceiling and transmits nothing past it', async () => {
    const calls: StubCall[] = [];
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot, POLICY_DEFAULT_CEILING);
    const resolvedCeiling = DEVELOPER_LIVE_POLICY_BINDING.defaultRunBudgetCeilingTokensPerFrozenUnit * prepared.coverageManifest!.units.length;
    // One unit's usage past the whole Run's resolved ceiling; the next unit is refused before it forms.
    const perUnit = { inputTokens: resolvedCeiling, outputTokens: 10_000 };
    const { units: responses } = await unitAnswers(prepared, perUnit);
    const settled = await runLive(store, bookId, prepared, owner(store, stubTransport({ calls, responses }), POLICY_DEFAULT_CEILING));

    expect(settled.providerResolutionPlan!.runBudgetCeiling).toEqual({ kind: 'tokens', maxTotalTokens: resolvedCeiling });
    // Exactly one transmission: the gate's ceiling precondition holds against the resolved total.
    expect(calls).toHaveLength(1);
    expect(settled.run!.state).toBe('interrupted');
    expect(settled.taskOutcome!.classification).toBe('interrupted');
    expect(settled.run!.transitions.at(-1)!.detail).toContain('run-budget-ceiling-reached');
    expect(settled.taskOutcome!.safeNextAction).toContain('--run-budget-ceiling');
    expect(settled.taskOutcome!.safeNextAction).not.toContain('账户限额');

    // The partial revision survives with the one unit it paid for, and the reduction and sampling
    // turns the policy names never dispatched either.
    const revision = settled.resultSetRevision!;
    expect(revision.coverage.unitsClosed).toBe(1);
    expect(revision.coverage.unitsTotal).toBe(SAMPLE1_UNITS);
    expect(revision.usage.inputTokens + revision.usage.outputTokens).toBe(perUnit.inputTokens + perUnit.outputTokens);
    const report = settled.taskOutcome!.report!;
    expect(report.usagePerStage['cross-unit-reduction']).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
    expect(report.usagePerStage['assurance-sampling']).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
    expect(report.unitRows.filter((row) => row.gapCode === 'not-attempted')).toHaveLength(SAMPLE1_UNITS - 1);

    // Nothing left the host past the one transmission: the ledger carries exactly that line.
    const lines = await ledgerLines(cacheRoot);
    expect(lines.filter((line) => line.outcome === 'transmitted')).toHaveLength(1);
    await store.close();
  });

  it('ends the Run on a Provider Account Limit with no retry, fallback, or second model', async () => {
    const calls: StubCall[] = [];
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    const { units: responses } = await unitAnswers(prepared);
    const execution = owner(store, stubTransport({
      calls,
      responses,
      // The gateway's limit shape is undocumented, so a bare 429 must already mean the account limit.
      override: () => ({ status: 429, body: { error: { message: 'usage limit reached', reset_at: '2026-09-08T00:00:00Z' } } }),
    }));
    const settled = await runLive(store, bookId, prepared, execution);

    // Exactly one transmission: a Provider Account Limit is not retry-safe, so no unit is repeated
    // and no later unit is dispatched. Under developer-live the limit ends the Run (ADR 0067 §Quota), as it always has; the
    // resumable stop of S16b is the rule outside it (MODEL-018).
    expect(calls).toHaveLength(1);
    expect(settled.run!.state).toBe('interrupted');
    expect(settled.taskOutcome!.classification).toBe('interrupted');
    expect(settled.taskOutcome!.safeNextAction).toContain('账户限额');
    expect(settled.taskOutcome!.safeNextAction).toContain('不会自动重试');
    expect(settled.taskOutcome!.safeNextAction).not.toContain('--run-budget-ceiling');
    expect(store.baselineAnalysisLedger.accountLimitOf(settled.run!.runRecordId)).toBeNull();

    const lines = await ledgerLines(cacheRoot);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ outcome: 'failed', status: 429, classification: 'quota-exhausted', resetWindow: '2026-09-08T00:00:00Z' });
    // A limit response is never cached; its terminal claim permits another attempt after replenishment.
    expect(await new ProviderResultCache(cacheRoot).readEntry(String(lines[0]!.cacheKey))).toEqual({ state: 'absent' });
    expect(await new ProviderResultCache(cacheRoot).readClaim(String(lines[0]!.claimKey))).toMatchObject({ state: 'failed' });
    await store.close();
  });

  // Issue #51 (S16c): an accepted request whose answer never comes back whole. It was sent, so the ledger says so — in its own
  // classification — and nothing caches it, so nothing replays a result nobody saw: the Run stops 结果待确认, which has no
  // 续行, and nothing in it ever transmits the range again.
  it('completes with an unknown-unit gap on a dropped answer, records it sent and uncached, and never transmits it again', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const inner = stubTransport({ calls, responses, named }) as unknown as (url: string, init: { headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;
    let dropped = 0;
    const transport = async (url: string, init: { headers: Record<string, string>; body: string }) => {
      const answered = await inner(url, init);
      if (dropped === 0 && /^分析单元 4\//mu.test((JSON.parse(init.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content)) {
        dropped += 1;
        return { status: 200, json: async () => { throw new Error('socket hang up'); } };
      }
      return answered;
    };
    const execution = owner(store, transport as unknown as typeof fetch);
    const stopped = await runLive(store, bookId, prepared, execution);
    const runRecordId = stopped.run!.runRecordId;
    // Every unit was sent once; the Run completes through its reduction and reflection with unit 4 kept as a gap.
    expect(calls).toHaveLength(SAMPLE1_UNITS + 2);
    expect(stopped.run!.state).toBe('completed-with-gaps');
    expect(stopped.state).toBe('settled');
    expect(stopped.taskOutcome?.classification).toBe('completed-with-gaps');
    expect(stopped.resultSetRevision!.gaps.map((gap) => [gap.unitOrdinal, gap.code])).toEqual([[4, 'outcome-unknown']]);
    expect(store.baselineAnalysisLedger.outcomeUnknownOf(runRecordId)).toBeNull();
    const lines = await ledgerLines(cacheRoot);
    expect(lines).toHaveLength(SAMPLE1_UNITS + 2);
    const unknown = lines.filter((line) => line.classification === 'outcome-unknown' && (line.validation as { step: string }).step.endsWith('/unit-4'));
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toMatchObject({ outcome: 'failed', status: 200, usage: null });
    // Nothing is cached, and the request stays held as possibly billed for every later reader (Issue #808).
    expect(await new ProviderResultCache(cacheRoot).readEntry(String(unknown[0]!.cacheKey))).toEqual({ state: 'absent' });
    expect(await new ProviderResultCache(cacheRoot).readClaim(String(unknown[0]!.claimKey))).toMatchObject({ state: 'outcome-unknown' });

    // A completed Run never resumes or re-sends unit 4; the development cache hold remains unknown.
    expect(() => execution.admitAndDispatch(runRecordId, store.baselineAnalysisLedger, { resume: true })).toThrow();
    expect(calls.filter((call) => /^分析单元 4\//mu.test((JSON.parse(call.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content))).toHaveLength(1);
    expect(await ledgerLines(cacheRoot)).toHaveLength(SAMPLE1_UNITS + 2);
    await store.close();
  });

  it('states the bound scope, version, route, and ceiling on every reading that names them', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const settled = await runLive(store, bookId, prepared, owner(store, stubTransport({ calls, responses, named })));
    expect(calls).toHaveLength(FULL_CHAIN_TURNS);

    // Not one surface may say the remote binding was refused or that nothing was transmitted while
    // this Run was transmitting: that contradiction is the defect (#307 problem P2).
    const consequence = settled.updateControls!.providerConsequence;
    for (const reading of [...settled.namedNonEffects, consequence]) {
      expect(reading).not.toContain('development-ci');
      expect(reading).not.toContain('拒绝');
      expect(reading).not.toContain('0 次');
    }

    // The scope, the version, the bound route, and the ceiling as the number the launch froze.
    const scopeStatement = settled.namedNonEffects.find((statement) => statement.includes('Provider Processing'))!;
    expect(scopeStatement).toContain(`developer-live · Provider Processing ${DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION}`);
    expect(scopeStatement).toContain('任务运行预算上限 500000 tokens');
    expect(scopeStatement).toContain('opencode-go · deepseek-v4.1-flash');
    expect(consequence).toContain(`developer-live · Provider Processing ${DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION}`);
    expect(consequence).toContain('任务运行预算上限 500000 tokens');
    expect(consequence).toContain('opencode-go · deepseek-v4.1-flash');
    // The transmission count an update states is the recomputed unit count, never zero.
    expect(consequence).toContain('每个重算单元形成一次实时传输并计入用量');
    // A developer-live plan always dispatches, so a blocked Run is unreachable under this scope.
    expect(settled.run!.blockedReasons).toBeNull();

    // The ceiling is read from the binding rather than from a second constant: another launch, another number.
    const narrower = liveBinding({ kind: 'tokens', maxTotalTokens: 250_000 }).live;
    expect(namedNonEffects(narrower).join('\n')).toContain('任务运行预算上限 250000 tokens');
    expect(providerConsequence(narrower)).toContain('任务运行预算上限 250000 tokens');
    expect(blockedReasons(narrower)[0]).toContain('任务运行预算上限 250000 tokens');
    await store.close();
  });

  // The exact text this file's base (dev@5aadb1c2) stated as constants, captured before they were
  // derived. J-03, J-04, and the local service suite pin these readings; deriving them from the bound
  // launch must not move one byte of what `development-ci` produces.
  it('leaves every development-ci reading byte-identical to the captured base text', () => {
    expect(namedNonEffects(null)).toEqual([
      '不修改稿件，不创建修订版或事实判定',
      '不创建学习资格、策略激活、Enrollment、Apply 或 Effect',
      '只读取当前图书的任务输入修订版，不读取其他图书',
      'development-ci · Provider Processing v1：0 次实时传输，远程绑定被拒绝',
      '凭据值不进入任务账本、协议帧、日志、诊断或 Session 内容',
    ]);
    expect(blockedReasons(null)).toEqual([
      '当前可信启动范围为 development-ci，Provider Processing v1 允许 0 次实时传输；远程 DeepSeek 绑定被拒绝。',
      '未提供 J-04 专用的本地确定性模型适配器控制，因此没有可执行的本地路由。',
      '运行授权已记录；派发前阻止，未创建 Session、未构造 Provider payload、未访问网络。',
    ]);
    expect(providerConsequence(null)).toBe(
      '与首次基线分析相同：远程 DeepSeek 绑定被 development-ci · Provider Processing v1 拒绝（0 次实时传输），只有 J-04 控制绑定的 AI7 本地确定性模型适配器可执行；外发数据类别 public-or-synthetic；未设置任务预算上限；只有重算单元形成模型请求并计入用量，复用单元不形成任何模型负载。',
    );
  });

  it('admits exactly the five Public SampleBooks as transmittable, exact sample1 first (Issue #990)', () => {
    expect([...DEVELOPER_LIVE_TRANSMITTABLE_SOURCE_DIGESTS]).toEqual(PUBLIC_SAMPLEBOOKS.map((book) => book.sha256));
    expect([...DEVELOPER_LIVE_TRANSMITTABLE_SOURCE_DIGESTS][0]).toBe(SAMPLE1_SOURCE_DIGEST);
  });

  it('offers 开始任务 on a live plan only while the credential its route resolves is present (Issue #420, S74a A3)', async () => {
    const { store, bookId, prepared } = await prepareLive(roots.dataRoot);
    const input = { bookId, kind: 'baseline-analysis' as const, ref: prepared.taskIntent!.taskIntentId };
    const plan = store.inspectTaskPlan(input);
    // The live route sends to a model service, so starting it needs its credential; the plan itself reads
    // ready whatever the credential is, and binds the envelope it froze.
    expect(plan.start).toEqual({ readiness: 'ready', needsModelConnection: true, planEnvelopeDigest: prepared.planEnvelope!.digest, categoryDigests: [], reconfirm: null });
    // The readiness dispatch checks, asked before any authorization: the value resolved and discarded.
    const calls: StubCall[] = [];
    const present = owner(store, stubTransport({ calls, responses: new Map() }));
    const absent = new BaselineAnalysisExecutionOwner({
      requestGovernor,
      ledger: store.baselineAnalysisLedger,
      launchPolicy,
      fixture: null,
      secretResolver: { resolve: async () => null },
      developerLive: { launch: { runBudgetCeiling: CEILING, providerCacheRoot: cacheRoot, validation: VALIDATION }, nativeFetch: stubTransport({ calls, responses: new Map() }) },
    });
    try {
      expect(await present.liveCredentialReadiness()).toBe('present');
      expect(await absent.liveCredentialReadiness()).toBe('missing');
      expect(await store.inspectTaskPlanWithConnection(input, () => present.liveCredentialReadiness())).toEqual(plan);
      const unconnected = await store.inspectTaskPlanWithConnection(input, () => absent.liveCredentialReadiness());
      // 模型未连接 with 开始任务 withheld, and nothing bound (MODEL-008).
      expect(unconnected.state).toEqual({ key: 'unconnected', label: '模型未连接' });
      expect(unconnected.start).toEqual({ readiness: 'needs-connection', needsModelConnection: true, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null });
      // The blocker is the Run's, never the plan's (OFF-009): no revision is invented and the ledger still
      // reads the plan current and authorizable, every frozen fact as it was.
      expect(unconnected.drift).toBeNull();
      expect({ ...unconnected, state: plan.state, start: plan.start }).toEqual(plan);
      const ledger = store.inspectBaselineAnalysis(bookId);
      expect(ledger.planRevision).toBeNull();
      expect(ledger.actions.canAuthorize).toBe(true);
      expect(ledger.planVersions).toHaveLength(1);
      // Nothing was transmitted and no Run exists: the check reads a credential, it starts nothing.
      expect(calls).toHaveLength(0);
      expect(ledger.authorization).toBeNull();
    } finally {
      await present.dispose();
      await absent.dispose();
    }
  });

  it('refuses to prepare a baseline analysis Task whose lineage is not a Public SampleBook, before any transport, workspace-profile pin, or credential is touched', async () => {
    // A composed sample1 excerpt has its own digest and is refused at preparation, before
    // authorization or transport. Only the exact five Public SampleBooks may be transmitted.
    const store = await openLiveStore(roots.dataRoot);
    const selectedPath = join(roots.inputRoot, 'non-sample1.docx');
    await composeManuscriptDocx(selectedPath, {
      source: ADMITTED_BASELINE_DOCX,
      startBlock: 1,
      blocks: 4,
      title: 'developer-live 非 sample1 血缘',
    });
    const staged = await store.stageSelectedManuscript(randomUUID(), selectedPath);
    expect(staged.source.format).toBe('DOCX');
    expect(staged.source.sourceSha256).not.toBe(SAMPLE1_SOURCE_DIGEST);
    const target = { kind: 'new-book', choiceId: 'new-book', confirmedTitle: staged.titleSuggestion.value } as const;
    const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, target, false);
    expect(review.reviewDigest).not.toBeNull();
    const commitId = randomUUID();
    const commit = await store.commitNewBookImport({
      draftId: staged.draftId,
      expectedDraftVersion: review.draftVersion,
      reviewDigest: review.reviewDigest!,
      commitId,
    });
    await store.acknowledgeImportCompletion(commitId);

    // No workspace-profile pin and no credential connection exist for this Book: the lineage check in
    // `#binding()` is the first condition it evaluates, ahead of the artifact-pin and credential checks
    // it also owns and ahead of the developer-live transmittable-set check in the execution owner.
    expect(refusalCode(() => store.createBaselineAnalysisPreparationWork(commit.bookId, BASELINE_ANALYSIS_TASK_GOAL, null, launchPolicy)))
      .toBe('ANALYSIS_LINEAGE_UNAVAILABLE');
    const summaryDb = new DatabaseSync(':memory:');
    try {
      const summary = runSynthesisKind(summaryDb, 'non-public-samplebook');
      expect(refusalCode(() => store.createReviewCategoryPreparationWork(commit.bookId, summary,
        { mode: 'review-first', selectedRange: null }, launchPolicy))).toBe('ANALYSIS_LINEAGE_UNAVAILABLE');
    } finally { summaryDb.close(); }
    await store.close();
  });
});

/**
 * The developer-live projection without the enrolled-background rule — as Provider Processing v12 read before v14 (Issue #863):
 * every other rule exactly as the selected policy projects it.
 */
function withoutBackgroundRule(policy: LaunchPolicyProjection): LaunchPolicyProjection {
  expect(policy.providerProcessing.admittedRules.filter((rule) => rule.backgroundOrigin).map((rule) => rule.ruleId))
    .toEqual(['enrolled-background-manuscript-analysis-processing']);
  return {
    ...policy,
    providerProcessing: { ...policy.providerProcessing, admittedRules: policy.providerProcessing.admittedRules.filter((rule) => !rule.backgroundOrigin) },
  };
}

/** The facts the dispatcher hands the store, a clock well past any quiet period. */
const BACKGROUND_RUNTIME = { routeExecutable: true, placeFree: true, capacity: 2, editorWorkBusy: false, now: Date.now() + 3_600_000, quietMs: 30_000 };

/** Exact sample1 enrolled for background analysis in a store bound to `policy`, with the stub answers its Run will want. */
async function enrolledLive(policy: LaunchPolicyProjection, ceilingTokens: number): Promise<{ store: EditorialStore; bookId: string; answers: ChainAnswers }> {
  const store = await openLiveStore(roots.dataRoot);
  store.baselineAnalysisLedger.bindLaunch({ ...liveBinding(CEILING), policy });
  recordMissingCredentialConnection(store, 'developer-live 主编辑角色连接');
  // A second copy, prepared by the editor and never started, only to read the answers a plan of exact sample1 wants.
  const reference = await importSample1Book(store, roots.codeRoot, 'developer-live 后台参照');
  await pinEditorialWorkspaceProfileRevision2(store, reference.bookId);
  let progress = store.createBaselineAnalysisPreparationWork(reference.bookId, BASELINE_ANALYSIS_TASK_GOAL, null, policy);
  while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
  const answers = await unitAnswers(progress.projection!);
  const imported = await importSample1Book(store, roots.codeRoot, 'developer-live 后台分析');
  await pinEditorialWorkspaceProfileRevision2(store, imported.bookId);
  const shown = store.inspectBackgroundAnalysisEnrollment(imported.bookId, BACKGROUND_RUNTIME);
  expect([shown.offer.canEnroll, shown.offer.reason]).toEqual([true, null]);
  store.enrollBackgroundAnalysis(imported.bookId, shown.offer.disclosureDigest!, 'backfill', { kind: 'book', seriesId: null }, ceilingTokens, BACKGROUND_RUNTIME);
  return { store, bookId: imported.bookId, answers };
}

describe('后台处理登记 under developer-live with a stub transport (Issue #864)', { timeout: 60_000 }, () => {
  it('holds two foreground places under a live launch and refuses any other capacity', async () => {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const held = heldTransport({ calls, responses, named });
    const execution = owner(store, held.transport);
    try {
      expect(execution.capacity).toBe(2);
      expect(() => new BaselineAnalysisExecutionOwner({
        requestGovernor,
        ledger: store.baselineAnalysisLedger, launchPolicy, fixture: null, capacity: 1, secretResolver: { resolve: async () => null },
        developerLive: { launch: { runBudgetCeiling: CEILING, providerCacheRoot: cacheRoot, validation: VALIDATION }, nativeFetch: held.transport },
      })).toThrowError(/运行名额设置无效/u);
      const authorized = store.authorizeBaselineAnalysis(bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
      execution.admitAndDispatch(authorized.dispatchRunRecordId!);
      await held.arrived(0);
      // One of the editor's Runs in flight: no place for another of theirs, the background place still free.
      expect([execution.busy, execution.full]).toEqual([false, false]);
      for (let index = 0; index < FULL_CHAIN_TURNS + 2; index += 1) held.release(index);
      await execution.whenIdle();
      expect([execution.busy, execution.full]).toEqual([false, false]);
    } finally {
      await execution.dispose();
    }
  });

  it.each([900_000, 400_000])('starts an enrolled background Run under its rule, held to the lower of share %i and the launch ceiling', async (share) => {
    // The selected developer-live policy (v14) projects the enrolled-background rule.
    const v14 = launchPolicy;
    const { store, bookId, answers } = await enrolledLive(v14, share);
    const calls: StubCall[] = [];
    const execution = owner(store, stubTransport({ calls, responses: answers.units, named: answers.named }), CEILING, v14);
    const dispatcher = new BackgroundAnalysisDispatcher({ store, execution, launchPolicy: v14, quietMs: 30_000, now: () => BACKGROUND_RUNTIME.now });
    try {
      dispatcher.nudge();
      await dispatcher.settled();
      await execution.whenIdle();
      const after = store.inspectBaselineAnalysis(bookId, (runRecordId) => execution.progressFor(runRecordId));
      expect([after.taskIntent!.mode, after.authorization!.origin]).toEqual(['first-baseline', 'background-analysis-enrollment']);
      const frozen = { kind: 'tokens', maxTotalTokens: Math.min(share, 500_000) };
      expect(after.planVersion!.materialInputs.runBudgetCeiling).toEqual(frozen);
      expect(store.baselineAnalysisLedger.loadExecutionPlan(after.run!.runRecordId).runBudgetCeiling).toEqual(frozen);
      expect(['completed', 'completed-with-gaps']).toContain(after.run!.state);
      expect(calls.length).toBeGreaterThan(0);
      expect(after.taskOutcome!.report!.background!.slice(0, 2)).toEqual(['由后台处理登记开始 · 按第 1 版登记', `范围：《developer-live 后台分析》这一本书；登记上限 ${share} tokens`]);
      expect(after.taskOutcome!.report!.background![2]).toContain(`这次运行的上限 ${frozen.maxTotalTokens} tokens`);
      // The loader independently re-checks the lower bound; changing the launch cannot silently execute the old plan.
      store.baselineAnalysisLedger.bindLaunch({ ...liveBinding({ kind: 'tokens', maxTotalTokens: 100 }), policy: v14 });
      expect(refusalCode(() => store.baselineAnalysisLedger.loadExecutionPlan(after.run!.runRecordId))).toBe('ANALYSIS_ROUTE_STALE');
    } finally {
      await dispatcher.dispose();
      await execution.dispose();
    }
  });

  it('refuses a background Run at admission under a policy with no enrolled-background rule, sending nothing', async () => {
    const v14 = launchPolicy;
    const { store, bookId } = await enrolledLive(v14, 400_000);
    // The start is recorded under v14 and left for its place; the owner then runs under v12, which has no such rule.
    const dispatcher = new BackgroundAnalysisDispatcher({
      store, launchPolicy: v14, quietMs: 30_000, now: () => BACKGROUND_RUNTIME.now,
      execution: { full: false, routeExecutable: true, capacity: 2, admitOrQueue: () => 'queued' },
    });
    dispatcher.nudge();
    await dispatcher.settled();
    await dispatcher.dispose();
    const waiting = store.inspectBaselineAnalysis(bookId, () => null);
    expect([waiting.authorization!.origin, waiting.run!.state, waiting.planVersion!.materialInputs.runBudgetCeiling])
      .toEqual(['background-analysis-enrollment', 'authorized', { kind: 'tokens', maxTotalTokens: 400_000 }]);
    const calls: StubCall[] = [];
    const execution = owner(store, stubTransport({ calls, responses: new Map() }), CEILING, withoutBackgroundRule(launchPolicy));
    try {
      expect(refusalCode(() => execution.admitOrQueue(waiting.run!.runRecordId, undefined, 'background'))).toBe('EXECUTION_ORIGIN_NOT_ADMITTED');
      expect(store.inspectBaselineAnalysis(bookId, () => null).run!.state).toBe('blocked-before-dispatch');
      expect(calls).toHaveLength(0);
    } finally {
      await execution.dispose();
    }
  });
});

describe('manual pause at a live bounded-turn boundary (#1114)', () => {
  type Stage = 'unit' | 'reduction' | 'sampling' | 'reflection';

  async function startHeldRun(stage: Stage) {
    const { store, bookId, prepared, responses, named, calls } = await liveScenario();
    const inner = stubTransport({ calls, responses, named });
    let release = () => {};
    let arrived = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { arrived = resolve; });
    const observed: { signal: AbortSignal | null; held: boolean } = { signal: null, held: false };
    const nativeFetch: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      const message = body.messages.at(-1)!.content;
      const matches = stage === 'reflection' ? message.startsWith('运行反思 ') : stage === 'reduction' ? parseCrossUnitMessageHeader(message) !== null
        : stage === 'sampling' ? parseAssuranceSamplingMessageHeader(message) !== null : message.startsWith('分析单元 1/');
      if (matches && !observed.held) {
        observed.held = true; observed.signal = init?.signal ?? null; arrived();
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(new DOMException('synthetic cancelled request', 'AbortError'));
          observed.signal?.addEventListener('abort', abort, { once: true });
          held.then(() => { observed.signal?.removeEventListener('abort', abort); resolve(); }, reject);
        });
      }
      return inner(url, init);
    };
    const execution = owner(store, nativeFetch, CEILING, launchPolicy, null);
    const taskIntentId = prepared.taskIntent!.taskIntentId;
    const runRecordId = store.authorizeBaselineAnalysis(bookId, taskIntentId, prepared.planEnvelope!.digest).dispatchRunRecordId!;
    execution.admitAndDispatch(runRecordId);
    await ready;
    return { store, bookId, taskIntentId, runRecordId, execution, observed, calls, release };
  }

  it.each(['unit', 'reduction', 'sampling'] as const)('%s pauses at the turn boundary and resumes the same attempt without repeating a turn', async (stage) => {
    const { store, bookId, taskIntentId, runRecordId, execution, observed, calls, release } = await startHeldRun(stage);
    try {
      const attemptId = store.baselineAnalysisLedger.executionBindingOf(runRecordId)!.attemptId;
      const before = calls.length;
      store.requestBaselineAnalysisPause(bookId, taskIntentId);
      execution.pauseRun(runRecordId);
      expect(store.inspectBaselineAnalysis(bookId, (id) => execution.progressFor(id)).state).toBe('pausing');
      expect(observed.signal?.aborted).toBe(false);
      expect(calls).toHaveLength(before);
      release();
      await execution.whenIdle();
      expect(store.inspectBaselineAnalysis(bookId, () => null).state).toBe('paused');
      expect(calls).toHaveLength(before + 1);
      execution.admitAndDispatch(runRecordId, store.baselineAnalysisLedger, { resume: true });
      await execution.whenIdle();
      expect(store.inspectBaselineAnalysis(bookId, () => null).run?.state).toBe('completed');
      expect(store.baselineAnalysisLedger.executionBindingOf(runRecordId)!.attemptId).toBe(attemptId);
      expect(calls).toHaveLength(FULL_CHAIN_TURNS);
      expect(new Set(calls.map((call) => call.body)).size).toBe(FULL_CHAIN_TURNS);
    } finally { release(); await execution.dispose(); }
  });

  it('lets explicit cancellation override a pending pause and marks the in-flight result unknown', async () => {
    const { store, bookId, taskIntentId, runRecordId, execution, observed, calls, release } = await startHeldRun('unit');
    try {
      const before = calls.length;
      store.requestBaselineAnalysisPause(bookId, taskIntentId);
      execution.pauseRun(runRecordId);
      expect(store.inspectBaselineAnalysis(bookId, (id) => execution.progressFor(id)).state).toBe('pausing');
      expect(observed.signal?.aborted).toBe(false);
      expect(calls).toHaveLength(before);
      store.requestBaselineAnalysisCancel(bookId, taskIntentId);
      execution.cancelRun(runRecordId);
      expect(observed.signal?.aborted).toBe(true);
      await execution.whenIdle();
      const cancelled = store.inspectBaselineAnalysis(bookId, () => null);
      expect(cancelled.state).toBe('cancelled');
      expect(cancelled.resultSetRevision?.gaps[0]?.code).toBe('outcome-unknown');
      expect(calls).toHaveLength(before);
    } finally { release(); await execution.dispose(); }
  });

  it('refuses pause and resume after completion while reflection finishes without abort', async () => {
    const { store, bookId, taskIntentId, runRecordId, execution, observed, calls, release } = await startHeldRun('reflection');
    try {
      expect(store.inspectBaselineAnalysis(bookId, () => null).run?.state).toBe('completed');
      expect(() => store.requestBaselineAnalysisPause(bookId, taskIntentId)).toThrow();
      expect(observed.signal?.aborted).toBe(false);
      release();
      await execution.whenIdle();
      expect(calls).toHaveLength(FULL_CHAIN_TURNS);
      expect(() => execution.admitAndDispatch(runRecordId, store.baselineAnalysisLedger, { resume: true })).toThrow();
    } finally { release(); await execution.dispose(); }
  });
});
