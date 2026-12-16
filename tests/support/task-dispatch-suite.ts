import { makeJ13Series } from '../support/series-consistency.js';
import { runSynopsisBaseline, appendBaselineUnitVariant } from '../support/synopsis-reuse.js';
import { appendTaskBaselineSynopses, MAX_TASK_SYNOPSIS_BYTES, taskSynopsisRequestDigest, remainingSynopsisMessageBytes, taskSynopsisMessageRequestDigest } from '../../src/service/analysis/baseline-synopsis.js';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { readFileSync } from 'node:fs';
import { sliceGraphemes } from '../../src/service/analysis/factual-review-contract.js';
import { writeFile } from 'node:fs/promises';
import { setLibraryDecision } from '../support/library-materials.js';
import { launchedRevisionModelLabels, markModelLabels } from '../../src/service/editorial-mark-source.js';
import { MODEL_SERVICE_CONNECTION_IDS, MODEL_SERVICE_ROUTES, type ModelServiceRouteId } from '../../src/shared/protocol/model-service.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountLaunchBar } from '../../src/renderer/components/launch-bar.js';
import { preferenceDefaults } from '../../src/shared/preferences.js';
import { installMiniDom, miniDocument } from './mini-dom.js';
import { BaselineAnalysisExecutionOwner, driveLaunchedLedgerRun, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { loadModelFixture } from '../../src/service/provider/model-fixture.js';
import { EditorialStore } from '../../src/service/store.js';
import { BASELINE_PROMPT_CONTRACT_DIGEST, parseUnitMessageHeader, unitRequestDigest } from '../../src/service/analysis/contract.js';
import { resolveFixtureEntry } from '../../src/service/provider/model-fixture.js';
import { BASELINE_ANALYSIS_TASK_GOAL, BASELINE_ANALYSIS_MODE_GOALS, type LaunchPolicyProjection } from '../../src/shared/protocol.js';
import type { RuntimeExecutionConfig } from '../../src/shared/runtime-execution-config.js';
import type { PlanEditsProjection } from '../../src/shared/protocol/analysis-plan.js';
import { capturedMapAnswer, capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { CUSTOM_DIMENSION_TEMPLATE, CUSTOM_DIMENSION_TITLE } from '../support/custom-analysis.js';
import { beginRewriteAsJ11, EVALUATION_REWRITE_FIXTURE_IDENTITY } from '../support/evaluation-rewrite.js';
import { finalizeAsJ11, runInitialEvaluationToEnd } from '../support/readers-report.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';
import { sample1Seed, type Sample1Seed } from '../support/sample1-seed.js';
import { seedModelEfforts } from './model-effort-catalogue.js';
import { WRITING_FIXTURE_IDENTITY, WRITING_REQUEST } from '../support/writing-task.js';
import { READERS_REPORT_FIXTURE_IDENTITY } from '../support/readers-report.js';

// The cases of the former tests/service/task-dispatch-launch.test.ts, moved verbatim (#1621) so that the callers in
// tests/service/task-dispatch-*.test.ts can run its subjects as files of their own.
/** The subjects the cases are split into, one test file each (#1621); a subject registers only its own cases. */
export type TaskDispatchSubject = 'synopsis-context' | 'one-step-analysis' | 'one-step-evaluations' | 'lifecycle';
const ONE_STEP_KINDS: Record<TaskDispatchSubject, ReadonlyArray<'baseline-analysis' | 'custom-analysis' | 'writing' | 'initial-evaluation' | 'readers-report' | 'evaluation-rewrite'>> = {
  'synopsis-context': [], lifecycle: [],
  'one-step-analysis': ['baseline-analysis', 'custom-analysis', 'writing'],
  'one-step-evaluations': ['initial-evaluation', 'readers-report', 'evaluation-rewrite'],
};

export function taskDispatchSuite(subject: TaskDispatchSubject): void {
// D4: the six ordinary drawer starts use real stores and SampleBook input. No task is dispatched to a provider here.
const KINDS = ['baseline-analysis', 'custom-analysis', 'writing', 'initial-evaluation', 'readers-report', 'evaluation-rewrite'] as const;
type Kind = typeof KINDS[number];
let roots: ServiceTestRoots;
let store: EditorialStore;
let governor: ModelRequestGovernor;
let policy: LaunchPolicyProjection;
let capture: ReturnType<typeof capturedOrdinaryExecution> | undefined;
let setupOwner: BaselineAnalysisExecutionOwner | undefined;
let dimensionId: string | undefined;
// Every case starts from a copy of one imported sample1 store (#1621); the case's first `book()` is that Book and a second Book is imported.
const seeded = sample1Seed({ title: 'sample1 任务派发' });
let placedBook: Sample1Seed['book'] | null = null;

beforeEach(async () => {
  dimensionId = undefined;
  roots = await createServiceTestRoots('ai7-task-dispatch-');
  governor = new ModelRequestGovernor();
  policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  const fixture = await loadModelFixture(join(roots.codeRoot, 'tests', 'fixtures', 'model'), EVALUATION_REWRITE_FIXTURE_IDENTITY);
  const seed = await seeded();
  seed.place(roots.dataRoot);
  placedBook = seed.book;
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, {
    induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false,
    baselineAnalysisRoute: { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage },
  });
  setupOwner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy: policy,
    fixture, secretResolver: { resolve: async () => null } });
});

const SYNOPSIS_KINDS = ['writing', 'initial-evaluation', 'readers-report', 'evaluation-rewrite'] as const;
type SynopsisKind = typeof SYNOPSIS_KINDS[number];

async function synopsisSchedule(kind: SynopsisKind, failedBaselineUnit = 0) {
  const answer = await lifecycleAnswers(kind);
  const closed = new Map<number, { state: 'closed'; unitOrdinal: number; result: unknown }>();
  const schedule: CapturedOrdinaryAnswer = request => {
    const definition = store.executionLedgerForRun(capture!.runRecordIds.get(request.requestId)!).definitionForDigest(request.contractDigest);
    if (definition.kind === 'baseline-manuscript-analysis' && request.stage === 'units' && request.unitOrdinal === failedBaselineUnit)
      return { kind: 'adapter-failure', code: 'CAPTURED_BASELINE_GAP', message: 'Captured baseline gap', status: 400 };
    const response = answer(request, definition);
    if (request.stage === 'units' && definition.kind !== 'baseline-manuscript-analysis' && response?.kind === 'unit-result')
      closed.set(request.unitOrdinal!, { state: 'closed', unitOrdinal: request.unitOrdinal!, result: JSON.parse(response.text) });
    return response;
  };
  return { schedule, closed };
}

function verifySynopsisRequest(launched: LaunchedTask, closed: Awaited<ReturnType<typeof synopsisSchedule>>['closed'], expected: boolean) {
  const facts = launched.ledger.loadExecutionPlan(launched.runRecordId);
  const definition = launched.ledger.definitionForDigest(facts.promptContractDigest);
  const blocks = new Map(launched.ledger.readRevisionBlocks(facts.checkpoint.manuscriptId, facts.checkpoint.revisionId).map(block => [block.blockId, block]));
  const context = { manifest: facts.manifest, blocks };
  const ordered = [...closed.values()].sort((a, b) => a.unitOrdinal - b.unitOrdinal);
  const base = definition.crossUnit!.step!.buildMessage(ordered, facts.manifest.units.length, context);
  const requests = capture!.requests.flatMap((request, index) => capture!.runRecordIds.get(request.requestId) === launched.runRecordId ? [{ request, wire: capture!.wireRequests[index]! }] : []);
  const final = requests.find(({ request }) => request.stage === 'cross-unit-reduction')!;
  expect(final).toBeDefined();
  expect(final.request.requestDigest).toBe(taskSynopsisRequestDigest(definition.crossUnit!.step!.requestDigest(ordered, context), facts.baselineSynopsisContext));
  const message = final.wire.messages.findLast(entry => entry.role === 'user')!.content;
  expect(message).toBe(appendTaskBaselineSynopses(base, facts.baselineSynopsisContext));
  expect(facts.baselineSynopsisContext !== undefined).toBe(expected);
  for (const { request, wire } of requests.filter(({ request }) => request.stage === 'units')) {
    const unit = facts.manifest.units.find(unit => unit.ordinal === request.unitOrdinal)!;
    expect(request.requestDigest).toBe(definition.requestDigest(unit.ordinal, unit.digest));
    expect(wire.messages.findLast(entry => entry.role === 'user')!.content).toBe(definition.buildUnitMessage(unit, facts.manifest.units.length, blocks));
    expect(wire.messages.some(entry => entry.content.includes('基线分析的分章概述（仅作全书脉络参考'))).toBe(false);
  }
  if (!expected) { expect(message).toBe(base); return; }
  expect(facts.baselineSynopsisContext!.manuscriptRevisionId).toBe(facts.checkpoint.revisionId);
  const payload = JSON.parse(message.slice(message.indexOf('\n{', base.length) + 1));
  expect(payload.synopses.length).toBeGreaterThan(0);
  expect(payload.synopses.every((unit: { synopsis: string }) => [...unit.synopsis].length <= 400)).toBe(true);
  if (facts.baselineSynopsisContext!.maximumMessageBytes !== null)
    expect(Buffer.byteLength(message, 'utf8')).toBeLessThanOrEqual(facts.baselineSynopsisContext!.maximumMessageBytes!);
  expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThanOrEqual(MAX_TASK_SYNOPSIS_BYTES);
  expect(message).not.toContain(facts.baselineSynopsisContext!.revisionId);
}

if (subject === 'synopsis-context') describe('frozen baseline chapter context on ordinary downstream final steps (#1500)', () => {
  it.each(SYNOPSIS_KINDS.flatMap(kind => ['matching', 'absent', 'other-revision'].map(baseline => ({ kind, baseline }))))(
    '$kind sends chapter context only at synthesis with $baseline baseline; preview equals frozen (#1500)', async ({ kind, baseline }) => {
      const target = await book(kind), { schedule, closed } = await synopsisSchedule(kind);
      ordinary(schedule); policy = capture!.policy;
      if (baseline !== 'absent') await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
      if (baseline === 'other-revision') typeBeforeLaunch(target);
      const launch = launchRequest(kind, target, {});
      const preview = store.previewTaskLaunch({ bookId: target.bookId, launch }, policy);
      const launched = commitLaunch(target, launch);
      const plan = store.inspectTaskPlan({ bookId: target.bookId, kind, ref: launched.taskIntentId });
      expect(preview.send).toBe(`${plan.scope.send}；${plan.service.send}`);
      expect(plan.scope.send.includes('全书综合的请求有余量时')).toBe(baseline === 'matching');
      driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
      expect(launched.ledger.currentRunState(launched.runRecordId)).toMatch(/^completed/u);
      verifySynopsisRequest(launched, closed, baseline === 'matching');
    });

  it('discloses closed-baseline missing units in the frozen plan and final ordinary request (#1500)', async () => {
    const target = await book('initial-evaluation'), { schedule, closed } = await synopsisSchedule('initial-evaluation', 8);
    ordinary(schedule); policy = capture!.policy;
    await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    const launched = command('initial-evaluation', target, {})();
    const frozen = launched.ledger.loadExecutionPlan(launched.runRecordId).baselineSynopsisContext!;
    expect(frozen.missingUnitOrdinals).toEqual([8]); expect(frozen.synopses).toHaveLength(7);
    expect(store.inspectTaskPlan({ bookId: target.bookId, kind: 'initial-evaluation', ref: launched.taskIntentId }).scope.send).toContain('缺少第 8 范围');
    driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
    verifySynopsisRequest(launched, closed, true);
    const final = capture!.wireRequests.findLast(wire => wire.messages.some(entry => entry.content.includes('基线分析的分章概述（仅作全书脉络参考'))) !;
    expect(final.messages.findLast(entry => entry.role === 'user')!.content).toContain('"missingUnitOrdinals":[8]');
  });

  it.each(SYNOPSIS_KINDS)('starts %s without a damaged baseline chain and explains the omission (#1500 R3)', async kind => {
    const target = await book(kind), { schedule, closed } = await synopsisSchedule(kind);
    ordinary(schedule); policy = capture!.policy;
    await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    appendBaselineUnitVariant(roots.dataRoot, target.bookId, 'bad-digest');
    const launch = launchRequest(kind, target, {}), preview = store.previewTaskLaunch({ bookId: target.bookId, launch }, policy);
    const launched = commitLaunch(target, launch), projection = launched.ledger.inspect(target.bookId);
    expect(projection.executionPlan).toMatchObject({ baselineSynopsisUnavailable: 'damaged-baseline' });
    expect(projection.executionPlan && 'baselineSynopsisContext' in projection.executionPlan ? projection.executionPlan.baselineSynopsisContext : undefined).toBeUndefined();
    const plan = store.inspectTaskPlan({ bookId: target.bookId, kind, ref: launched.taskIntentId });
    expect(preview.send).toBe(`${plan.scope.send}；${plan.service.send}`);
    expect(plan.scope.send).toContain('分章概述记录无法读取');
    expect(plan.technical.find(row => row.key === 'baseline-synopsis-unavailable')?.value).toBe('damaged-baseline');
    driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
    verifySynopsisRequest(launched, closed, false);
    expect(launched.ledger.currentRunState(launched.runRecordId)).toMatch(/^completed/u);
  });

  it('lists a closed baseline unit without a string synopsis as missing (#1500 R4)', async () => {
    const target = await book('initial-evaluation'), { schedule, closed } = await synopsisSchedule('initial-evaluation');
    ordinary(schedule); policy = capture!.policy;
    await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    appendBaselineUnitVariant(roots.dataRoot, target.bookId, 'missing-synopsis');
    const launched = command('initial-evaluation', target, {})();
    expect(launched.ledger.loadExecutionPlan(launched.runRecordId).baselineSynopsisContext).toMatchObject({ missingUnitOrdinals: [2] });
    driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
    verifySynopsisRequest(launched, closed, true);
  });

  it.each(['partial', 'header-only', 'none'] as const)(
    'freezes registered model capacity and records the actual final input with %s room (#1500 R1 R2)', async room => {
      const target = await book('initial-evaluation'), answer = await lifecycleAnswers('initial-evaluation');
      const provider = JSON.parse(readFileSync(join(roots.codeRoot, 'config/providers/anthropic-claude.json'), 'utf8'));
      const registered = provider.routes[0], model = registered.models.filter((entry: { context: { tokens: number | null } }) => entry.context.tokens !== null).sort((a: { context: { tokens: number } }, b: { context: { tokens: number } }) => a.context.tokens - b.context.tokens)[0];
      const route = MODEL_SERVICE_ROUTES.find(route => route === registered.routeId)!;
      expect(route).toBeDefined();
      const paragraph = store.baselineAnalysisLedger.readWorkingBlocks(target.branchId).find(block => [...block.text].length > 400)!.text.replace(/[^\p{Script=Han}]/gu, '');
      const values = new Map<number, { schema: string; unitOrdinal: number; observations: Array<{ itemId: string; blockOrdinals: number[]; note: string }> }>();
      const closed = new Map<number, { state: 'closed'; unitOrdinal: number; result: unknown }>();
      ordinary(request => {
        const definition = store.executionLedgerForRun(capture!.runRecordIds.get(request.requestId)!).definitionForDigest(request.contractDigest);
        const response = answer(request, definition);
        if (request.stage !== 'units' || response?.kind !== 'unit-result') return response;
        const value = JSON.parse(response.text);
        if (definition.kind === 'baseline-manuscript-analysis') value.synopsis = paragraph;
        else {
          Object.assign(value, values.get(request.unitOrdinal!)!);
          const facts = store.executionLedgerForRun(capture!.runRecordIds.get(request.requestId)!).loadExecutionPlan(capture!.runRecordIds.get(request.requestId)!);
          const parsed = definition.parseUnitResult(JSON.stringify(value), facts.manifest.units[request.unitOrdinal! - 1]!);
          if (!parsed.ok) throw new Error('CAPACITY_PROBE_UNIT_INVALID');
          closed.set(request.unitOrdinal!, { state: 'closed', unitOrdinal: request.unitOrdinal!, result: parsed.result });
        }
        return { ...response, text: JSON.stringify(value) };
      }, {}, route); policy = capture!.policy;
      await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
      store.selectMainRoleModel(route, model.modelId, 'off');
      const launch = launchRequest('initial-evaluation', target, { modelConnectionId: MODEL_SERVICE_CONNECTION_IDS[route], modelId: model.modelId, reasoningEffort: 'off' });
      const preview = store.previewTaskLaunch({ bookId: target.bookId, launch }, policy), launched = commitLaunch(target, launch);
      const facts = launched.ledger.loadExecutionPlan(launched.runRecordId), definition = launched.ledger.definitionForDigest(facts.promptContractDigest), frozen = facts.baselineSynopsisContext!;
      expect(launched.ledger.frozenPlan(launched.taskIntentId, facts.planEnvelopeDigest).components['provider-resolution-plan']).toMatchObject({ executionRoute: { kind: route, model: model.modelId } });
      expect(frozen.maximumMessageBytes).toBe(remainingSynopsisMessageBytes(model.context.tokens, definition.systemPrompt));
      expect(frozen.maximumMessageBytes).not.toBeNull();
      expect(preview.send).toBe(`${store.inspectTaskPlan({ bookId: target.bookId, kind: 'initial-evaluation', ref: launched.taskIntentId }).scope.send}；${store.inspectTaskPlan({ bookId: target.bookId, kind: 'initial-evaluation', ref: launched.taskIntentId }).service.send}`);
      for (const unit of facts.manifest.units) {
        const response = answer({ stage: 'units', unitOrdinal: unit.ordinal, attemptIndex: 1 }, definition)!;
        if (response.kind !== 'unit-result') throw new Error('CAPACITY_PROBE_ANSWER_MISSING');
        const value = JSON.parse(response.text), first = value.observations[0];
        values.set(unit.ordinal, { ...value, observations: Array.from({ length: 40 }, () => ({ ...first, note: sliceGraphemes(paragraph, 0, 1) })) });
      }
      const crossContext = { manifest: facts.manifest, blocks: new Map() };
      const outcomes = () => facts.manifest.units.map(unit => {
        const parsed = definition.parseUnitResult(JSON.stringify(values.get(unit.ordinal)), unit);
        if (!parsed.ok) throw new Error('CAPACITY_PROBE_UNIT_INVALID');
        return { state: 'closed' as const, unitOrdinal: unit.ordinal, result: parsed.result };
      });
      const baseMessage = () => definition.crossUnit!.step!.buildMessage(outcomes(), facts.manifest.units.length, crossContext);
      const fullAppendix = appendTaskBaselineSynopses('', { ...frozen, maximumMessageBytes: null });
      const headerBytes = Buffer.byteLength(fullAppendix.slice(0, fullAppendix.indexOf('\n{') + 1));
      const desiredRoom = room === 'partial' ? 4000 : room === 'header-only' ? headerBytes : 0;
      const targetBytes = frozen.maximumMessageBytes! - desiredRoom;
      for (const value of values.values()) for (const observation of value.observations) {
        const before = Buffer.byteLength(baseMessage()), original = observation.note;
        let low = 1, high = 200;
        while (low < high) {
          const length = Math.ceil((low + high) / 2), candidate = sliceGraphemes(paragraph, 0, length);
          if (before - Buffer.byteLength(original) + Buffer.byteLength(candidate) <= targetBytes) low = length; else high = length - 1;
        }
        observation.note = sliceGraphemes(paragraph, 0, low);
      }
      // ASCII space is normalized out of notes; an exact byte remainder is not needed: Chinese prefixes leave at most two bytes.
      expect(targetBytes - Buffer.byteLength(baseMessage())).toBeLessThan(4);
      driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
      const finalIndex = capture!.requests.findIndex(request => capture!.runRecordIds.get(request.requestId) === launched.runRecordId && request.stage === 'cross-unit-reduction');
      expect(finalIndex).toBeGreaterThanOrEqual(0);
      const request = capture!.requests[finalIndex]!, message = capture!.wireRequests[finalIndex]!.messages.findLast(entry => entry.role === 'user')!.content;
      const ordered = [...closed.values()].sort((a, b) => a.unitOrdinal - b.unitOrdinal), inputDigest = canonicalRecord(ordered).digest;
      const base = definition.crossUnit!.step!.buildMessage(ordered, facts.manifest.units.length, crossContext), baseRequest = definition.crossUnit!.step!.requestDigest(ordered, crossContext);
      expect(message).toBe(appendTaskBaselineSynopses(base, frozen));
      expect(Buffer.byteLength(message)).toBeLessThanOrEqual(frozen.maximumMessageBytes!);
      expect(request.requestDigest).toBe(taskSynopsisMessageRequestDigest(baseRequest, message));
      if (room === 'partial') {
        const payload = JSON.parse(message.slice(message.lastIndexOf('\n{') + 1));
        expect(payload.synopses.length).toBeGreaterThan(0); expect(payload.shortenedUnitOrdinals.length).toBeGreaterThan(0);
        expect(request.inputDigest).toBe(canonicalRecord({ inputDigest, baselineSynopsisSent: payload }).digest);
      } else if (room === 'header-only') {
        expect(message).toContain('全部省略'); expect(request.inputDigest).toBe(canonicalRecord({ inputDigest, baselineSynopsisOmitted: 'capacity' }).digest);
      } else { expect(message).toBe(base); expect(request.inputDigest).toBe(inputDigest); expect(request.requestDigest).toBe(baseRequest); }
    });

  it('keeps the chapter chain for an unregistered custom-model context with only the supplement cap (#1500)', async () => {
    const target = await book('writing'), { schedule, closed } = await synopsisSchedule('writing');
    ordinary(schedule); policy = capture!.policy;
    await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    const launched = command('writing', target, { modelId: 'custom-model-without-context-registration' })();
    expect(launched.ledger.loadExecutionPlan(launched.runRecordId).baselineSynopsisContext).toMatchObject({
      maximumMessageBytes: null, maximumSupplementBytes: 24 * 1024,
    });
    const plan = store.inspectTaskPlan({ bookId: target.bookId, kind: 'writing', ref: launched.taskIntentId });
    expect(plan.scope.send).toContain('每条最多 400 字'); expect(plan.scope.send).not.toMatch(/unregistered|未登记|KiB/u);
    expect(plan.technical.find(row => row.key === 'baseline-synopsis-capacity')!.value).toContain('unregistered');
    driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
    verifySynopsisRequest(launched, closed, true);
  });

  it.each(['writing', 'initial-evaluation'] as const)('keeps an already-frozen %s task unchanged when its baseline closes after launch (#1500)', async kind => {
    const target = await book(kind), { schedule, closed } = await synopsisSchedule(kind);
    ordinary(schedule); policy = capture!.policy;
    const launched = command(kind, target, {})();
    const before = launched.ledger.loadExecutionPlan(launched.runRecordId);
    const plan = store.inspectTaskPlan({ bookId: target.bookId, kind, ref: launched.taskIntentId });
    expect(before.baselineSynopsisContext).toBeUndefined();
    await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    expect(launched.ledger.loadExecutionPlan(launched.runRecordId).planEnvelopeDigest).toBe(before.planEnvelopeDigest);
    expect(store.inspectTaskPlan({ bookId: target.bookId, kind, ref: launched.taskIntentId }).scope.send).toBe(plan.scope.send);
    driveLaunchedLedgerRun(capture!.owner, launched); await capture!.owner.whenIdle();
    verifySynopsisRequest(launched, closed, false);
  });

  it.each([false, true])('restores the launched chapter chain after in-flight pause and restart=%s, ignoring a newer baseline and replay (#1500)', async reopen => {
    const target = await book('writing'), { schedule, closed } = await synopsisSchedule('writing');
    let newer = false, targetRun = '', holding = true, reached!: () => void, release!: () => void;
    const held = new Promise<void>(resolve => { reached = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const answer: CapturedOrdinaryAnswer = (request, message) => {
      const response = schedule(request, message);
      if (!newer || parseUnitMessageHeader(message) === null || response?.kind !== 'unit-result') return response;
      const value = JSON.parse(response.text); value.synopsis += '（第二次分析）';
      return { ...response, text: JSON.stringify(value) };
    };
    ordinary(answer, { transportHold: async request => {
      if (holding && request.stage === 'units' && capture!.runRecordIds.get(request.requestId) === targetRun) { holding = false; reached(); await gate; }
    } }); policy = capture!.policy;
    await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    const launch = launchRequest('writing', target, { modelId: 'deepseek-v4.1-flash', reasoningEffort: 'high' });
    let launched = commitLaunch(target, launch); targetRun = launched.runRecordId;
    const before = launched.ledger.loadExecutionPlan(targetRun);
    driveLaunchedLedgerRun(capture!.owner, launched);
    try {
      await Promise.race([held, capture!.owner.whenDone(targetRun).then(() => { throw new Error('request-ended-before-hold'); })]);
      const paused = store.requestTaskRunControl({ bookId: target.bookId, kind: 'writing', ref: launched.taskIntentId, action: 'pause' });
      capture!.owner.pauseRun(paused.runRecordId!, paused.ledger);
    } finally { release(); }
    await capture!.owner.whenIdle(); expect(launched.ledger.currentRunState(targetRun)).toBe('paused');
    newer = true; await runSynopsisBaseline(store, capture!.owner, target.bookId, policy);
    expect(store.inspectBaselineAnalysis(target.bookId).resultSetRevision!.revisionId).not.toBe(before.baselineSynopsisContext!.revisionId);
    if (reopen) { await restart(answer); policy = capture!.policy; launched = { ...launched, ledger: store.executionLedgerForRun(targetRun) }; }
    store.selectMainRoleModel('opencode-go', 'changed-default', 'off');
    expect(launched.ledger.loadExecutionPlan(targetRun).baselineSynopsisContext).toEqual(before.baselineSynopsisContext);
    expect(launched.ledger.loadExecutionPlan(targetRun).planEnvelopeDigest).toBe(before.planEnvelopeDigest);
    capture!.owner.admitAndDispatch(targetRun, launched.ledger, { resume: true }); await capture!.owner.whenIdle();
    verifySynopsisRequest(launched, closed, true);
    const final = capture!.wireRequests.findLast(wire => wire.messages.some(entry => entry.content.includes('基线分析的分章概述（仅作全书脉络参考')))!;
    expect(final.messages.findLast(entry => entry.role === 'user')!.content).not.toContain('第二次分析');
    expect(final.model).toBe('deepseek-v4.1-flash');
    const sent = capture!.requests.length, replay = commitLaunch(target, launch);
    expect(replay).toMatchObject({ repeated: true, runRecordId: targetRun });
    driveLaunchedLedgerRun(capture!.owner, replay); await capture!.owner.whenIdle(); expect(capture!.requests).toHaveLength(sent);
  });
});
afterEach(async () => {
  await capture?.owner.dispose();
  await setupOwner?.dispose();
  governor.close(); await governor.whenIdle();
  capture?.assertMatched();
  store?.markCleanShutdown(); store?.close();
  await roots?.dispose();
  capture = undefined; setupOwner = undefined;
  // A seeded Book no case took would be a Book the case never had before the seed.
  expect(placedBook).toBeNull();
});

async function book(kind: Kind, instruction = false) {
  let imported = placedBook;
  placedBook = null;
  if (imported === null) {
    imported = await importSample1Book(store, roots.codeRoot, 'sample1 任务派发');
    await pinEditorialWorkspaceProfileRevision2(store, imported.bookId);
  }
  let recordId = '';
  if (kind === 'evaluation-rewrite' || kind === 'readers-report') {
    if (store.getModelServiceConnection() === null) recordMissingCredentialConnection(store, '初评本地检查');
    await runInitialEvaluationToEnd(store, setupOwner!, imported.bookId, policy);
    finalizeAsJ11(store, imported.bookId);
    if (kind === 'evaluation-rewrite') recordId = beginRewriteAsJ11(store, imported.bookId).recordId;
  }
  if (instruction) selectInstruction(kind, imported.bookId);
  return { ...imported, recordId };
}

const INSTRUCTION = '保留叙述中的短句。';
function selectInstruction(kind: Kind, bookId: string, instruction = INSTRUCTION, exemptions = false): void {
  // Custom dimensions have no registered procedure selection surface.
  if (kind === 'custom-analysis') return;
  const executor = kind === 'initial-evaluation' ? 'evaluation' : kind === 'baseline-analysis' ? 'baseline-manuscript-analysis' : kind;
  const original = store.procedureLibrary({ action: 'inspect' }).procedures.find(entry => entry.executorKind === executor)!;
  const changed = store.procedureLibrary({ action: 'save', input: { procedureId: original.procedureId,
    basedOn: { procedureId: original.procedureId, version: original.version, digest: original.digest },
    title: original.document.title, editorInstruction: instruction, stages: original.document.stages.map((stage, index) => exemptions && index === 0 ? { ...stage, exemptionRules: ['方言对白不算语病。'] } : stage) } }).procedures.find(entry => entry.procedureId === original.procedureId)!;
  store.procedureLibrary({ action: 'select', bookId, procedure: { procedureId: changed.procedureId, version: changed.version, digest: changed.digest } });
}

function ordinary(answer: CapturedOrdinaryAnswer = () => undefined, controls: Parameters<typeof capturedOrdinaryExecution>[5] = {}, route: ModelServiceRouteId = 'opencode-go'): void {
  const search = store.getSearchBackendConnections().find(connection => connection.backendId === 'search-tinyfish') ?? store.saveSearchBackendCredential('search-tinyfish', null, 'needs-attention');
  store.saveSearchBackendCredential('search-tinyfish', search.credentialReference, 'ready');
  store.selectSearchBackend('search-tinyfish');
  capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer, controls, route);
  seedModelEfforts(store, route, {
    'account-future-model': ['high'], 'account-future-a': ['high'], 'account-future-b': ['low'],
    'custom-relaunch-model': ['low'], 'account-baseline': ['high'], 'account-writing': ['low'], 'service-a-model': ['high'],
  });
}

async function restart(answer?: CapturedOrdinaryAnswer): Promise<void> {
  await capture?.owner.dispose(); capture?.assertMatched(); capture = undefined;
  await setupOwner?.dispose(); setupOwner = undefined;
  store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  ordinary(answer);
}

/** Instance preferences can outlive a database replacement; this is a real connection from the previous database. */
async function previousConnectionId(currentIds: ReadonlyArray<string>): Promise<string> {
  const previousRoots = await createServiceTestRoots('ai7-previous-dispatch-');
  const previous = await EditorialStore.open(previousRoots.dataRoot, previousRoots.codeRoot);
  try {
    const route = MODEL_SERVICE_ROUTES.find(route => !currentIds.includes(MODEL_SERVICE_CONNECTION_IDS[route]));
    if (route === undefined) throw new Error('expected-an-unenrolled-channel');
    const connection = previous.saveModelServiceConnection('旧实例选择', null, 'needs-attention', route);
    return previous.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', route).connectionId;
  } finally { previous.markCleanShutdown(); previous.close(); await previousRoots.dispose(); }
}

function launchRequest(kind: Kind, target: Awaited<ReturnType<typeof book>>, executionConfig: RuntimeExecutionConfig, clientCommandId = randomUUID(), rememberedChoice = false, planEdits?: PlanEditsProjection, startWhen: 'now' | 'idle' | 'when-online' = 'now'): import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'] {
  const common = { clientCommandId, executionConfig, rememberedChoice, startWhen, ...(planEdits === undefined ? {} : { planEdits }) };
  switch (kind) {
    case 'baseline-analysis': {
      const again = store.inspectBaselineAnalysis(target.bookId).resultSetRevision !== null;
      return { operation: 'launchBaselineAnalysis', input: { ...common, goal: again ? BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'] : BASELINE_ANALYSIS_TASK_GOAL,
        update: again ? { mode: 'reanalyze-book', selectedRange: null } : null } };
    }
    case 'custom-analysis': {
      dimensionId ??= store.saveCustomAnalysisDimension({ dimensionId: null, title: CUSTOM_DIMENSION_TITLE, questionTemplate: CUSTOM_DIMENSION_TEMPLATE }).dimensions[0]!.dimensionId;
      const selectedDimension = dimensionId;
      const again = store.inspectCustomAnalysisDimensions(target.bookId).dimensions.find(dimension=>dimension.dimensionId===selectedDimension)?.book?.latest != null;
      return { operation: 'launchCustomAnalysis', input: { ...common, dimensionId: selectedDimension, update: again ? { mode: 'reanalyze-book', selectedRange: null } : null } };
    }
    case 'writing': return { operation: 'launchWritingTask', input: { ...common, ...WRITING_REQUEST } };
    case 'initial-evaluation': return { operation: 'launchInitialEvaluation', input: common };
    case 'readers-report': return { operation: 'launchReadersReport', input: { ...common, template: 'author' } };
    case 'evaluation-rewrite': return { operation: 'launchEvaluationRewrite', input: { ...common, recordId: target.recordId } };
  }
}

function command(kind: Kind, target: Awaited<ReturnType<typeof book>>, executionConfig: RuntimeExecutionConfig, clientCommandId = randomUUID(), rememberedChoice = false, planEdits?: PlanEditsProjection, startWhen: 'now' | 'idle' | 'when-online' = 'now', serviceStartWhen: 'now' | 'when-online' = 'now') {
  const launch = launchRequest(kind, target, executionConfig, clientCommandId, rememberedChoice, planEdits, startWhen);
  return () => {
    return commitLaunch(target, launch, serviceStartWhen);
  };
}

function commitLaunch(target: { bookId: string }, launch: import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'], serviceStartWhen: 'now' | 'when-online' = 'now') {
    switch (launch.operation) {
      case 'launchBaselineAnalysis': return store.launchBaselineAnalysis({ ...launch.input, bookId: target.bookId }, policy, serviceStartWhen);
      case 'launchCustomAnalysis': return store.launchCustomAnalysis({ ...launch.input, bookId: target.bookId }, policy, serviceStartWhen);
      case 'launchWritingTask': return store.launchWritingTask({ ...launch.input, bookId: target.bookId }, policy, serviceStartWhen);
      case 'launchInitialEvaluation': return store.launchInitialEvaluation({ ...launch.input, bookId: target.bookId }, policy, serviceStartWhen);
      case 'launchReadersReport': return store.launchReadersReport({ ...launch.input, bookId: target.bookId }, policy, serviceStartWhen);
      case 'launchEvaluationRewrite': return store.launchEvaluationRewrite({ ...launch.input, bookId: target.bookId }, policy, serviceStartWhen);
      default: throw new Error('expected a ledger task launch');
    }
}

type LaunchBook = Awaited<ReturnType<typeof book>>;
type LaunchedTask = ReturnType<ReturnType<typeof command>>;

/** Reuse admitted response bytes of this exact SampleBook/kind; the ordinary adapter still builds and admits every request. */
async function lifecycleAnswers(kind: Kind) {
  const fixtureId = kind === 'writing' ? WRITING_FIXTURE_IDENTITY : kind === 'readers-report' ? READERS_REPORT_FIXTURE_IDENTITY
    : kind === 'custom-analysis' ? 'sample1-custom-analysis-authored' : kind === 'baseline-analysis' ? 'sample1-baseline-happy' : EVALUATION_REWRITE_FIXTURE_IDENTITY;
  const fixtures = await Promise.all([fixtureId, 'sample1-baseline-transient-retry'].map(id =>
    loadModelFixture(join(roots.codeRoot, 'tests', 'fixtures', 'model'), id)));
  const entries = fixtures.flatMap(fixture => [...fixture.entries.values()]).flatMap(entry => {
    if (entry.response?.kind !== 'unit-result') return [];
    try { return [{ entry, schema: String(JSON.parse(entry.response.text).schema) }]; } catch { return []; }
  });
  return (request: Pick<Parameters<CapturedOrdinaryAnswer>[0], 'stage' | 'unitOrdinal' | 'attemptIndex'>, definition: LaunchedTask['ledger']['definition']) => {
    const schema = request.stage === 'units' ? definition.unitResultSchema : request.stage === 'cross-unit-reduction' ? definition.crossUnit?.resultSchema
      : request.stage === 'assurance-sampling' ? definition.assurance?.resultSchema : request.stage === 'run-report-reflection' ? 'ai7.analysis.run-report-reflection-result/1' : null;
    const ordinal = request.stage === 'units' ? request.unitOrdinal : 0;
    return entries.find(({ entry, schema: actual }) => actual === schema && entry.unitOrdinal === ordinal &&
      (entry.attempt === null || entry.attempt === request.attemptIndex))?.entry.response;
  };
}

async function launchedLifecycle(kind: Kind, instruction: boolean) {
  const target = await book(kind, instruction), answer = await lifecycleAnswers(kind);
  let held!: () => void, release!: () => void, holding = true;
  const reached = new Promise<void>(resolve => { held = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  let launched!: LaunchedTask;
  const schedule: CapturedOrdinaryAnswer = request => answer(request, launched.ledger.definition);
  ordinary(schedule, { unitHold: async () => { if (holding) { holding = false; held(); await gate; } } });
  launched = command(kind, target, { modelId: 'account-future-model', reasoningEffort: 'high' }, randomUUID(), false,
    { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 500_000 } })();
  driveLaunchedLedgerRun(capture!.owner, launched);
  return { target, launched, schedule, reached: Promise.race([reached, capture!.owner.whenDone(launched.runRecordId).then(() => { throw new Error('run-ended-before-unit-hold'); })]), release };
}

function controlLaunched(kind: Kind, target: LaunchBook, launched: LaunchedTask, action: 'pause' | 'cancel' | 'resume') {
  if (kind === 'baseline-analysis' || kind === 'custom-analysis') return {
    runRecordId: action === 'cancel' ? store.requestBaselineAnalysisCancel(target.bookId, launched.taskIntentId)
      : action === 'pause' ? store.requestBaselineAnalysisPause(target.bookId, launched.taskIntentId)
        : store.continuableBaselineAnalysisRun(target.bookId, launched.taskIntentId),
    ledger: store.executionLedgerForRun(launched.runRecordId),
  };
  return store.requestTaskRunControl({ bookId: target.bookId, kind, ref: launched.taskIntentId, action });
}

function typeBeforeLaunch(target: LaunchBook) {
  const shown = store.getManuscriptWindow(target.manuscriptId, target.branchId, null);
  const paragraph = shown.blocks.find(block => block.kind === 'paragraph')!;
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: target.manuscriptId, branchId: target.branchId,
    baseRevisionId: shown.revisionId, blockId: paragraph.blockId, windowStartBlockId: shown.blocks[0]!.blockId,
    baseBlockDigest: paragraph.digest, expectedJournalSequence: shown.journalSequence,
    fromGrapheme: 0, toGrapheme: 0, insertText: '。' });
  return store.getManuscriptWindow(target.manuscriptId, target.branchId, null);
}

function expectTaskAttribution(kind: Kind, target: LaunchBook, launched: LaunchedTask, effort: string): void {
  const task = store.inspectBookTasks(target.bookId, () => null).groups.flatMap(group => group.items)
    .find(entry => entry.item.technical.some(line => line.key === 'run-record' && line.value.includes(launched.runRecordId)));
  expect(task?.item.modelLabel).toContain(`@${effort}`);
  if (kind === 'writing') expect(store.inspectWritingTask(target.bookId).task?.modelLabel).toBe(task?.item.modelLabel);
  else if (kind === 'initial-evaluation') expect(store.inspectEvaluation(target.bookId, null).initial.task?.modelLabel).toBe(task?.item.modelLabel);
  else if (kind === 'readers-report') expect(store.inspectEvaluation(target.bookId, null).readersReport.task?.modelLabel).toBe(task?.item.modelLabel);
  else if (kind === 'evaluation-rewrite') expect(store.inspectEvaluation(target.bookId, target.recordId).rewrite.task?.modelLabel).toBe(task?.item.modelLabel);
  if (kind === 'custom-analysis') expect(task?.item.object).toMatchObject({ kind: 'analysis', customTitle: CUSTOM_DIMENSION_TITLE });
}

function expectProducedAttribution(kind: Kind, target: LaunchBook, launched: LaunchedTask, label: string): void {
  const projection = store.executionLedgerForRun(launched.runRecordId).inspect(target.bookId);
  expect(projection.taskOutcome?.report?.modelLabel).toBe(label);
  if (kind === 'writing') expect(store.inspectWritingTask(target.bookId).types.find(type=>type.typeId===WRITING_REQUEST.typeId)?.drafted?.modelLabel).toBe(label);
  else if (kind === 'initial-evaluation') expect(store.inspectEvaluation(target.bookId, null).initial.latest?.modelLabel).toBe(label);
  else if (kind === 'readers-report') expect(store.inspectEvaluation(target.bookId, null).readersReport.templates.find(template=>template.template==='author')?.drafted?.modelLabel).toBe(label);
  else if (kind === 'evaluation-rewrite') expect(store.inspectEvaluation(target.bookId, target.recordId).rewrite.proposal?.modelLabel).toBe(label);
}

function expectLaunchAuthorityOnly(kind: Kind, launches: ReadonlyArray<LaunchedTask>): void {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    expect(db.prepare('SELECT count(*) n FROM task_launch_snapshots WHERE task_kind = ?').get(kind)?.n).toBe(launches.length);
    for (const launched of launches) {
      // Units, reductions and sampling share this one Run; no later step is reserved as another authorized Run.
      expect(db.prepare('SELECT count(*) n FROM analysis_run_records WHERE task_intent_id = ?').get(launched.taskIntentId)?.n).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM analysis_run_authorizations WHERE task_intent_id = ?').get(launched.taskIntentId)?.n).toBe(1);
      const authority = db.prepare(`SELECT a.canonical_json FROM analysis_run_records r JOIN analysis_run_authorizations a USING(authorization_id) WHERE r.run_record_id = ?`).get(launched.runRecordId);
      expect(JSON.parse(String(authority?.canonical_json)).launchSnapshotId).toEqual(expect.any(String));
      expect(db.prepare('SELECT count(*) n FROM analysis_plan_revisions WHERE task_intent_id = ?').get(launched.taskIntentId)?.n).toBe(0);
      expect(launched.ledger.currentRunState(launched.runRecordId)).toBe('authorized');
    }
  } finally { db.close(); }
}

function reconcileAll() {
  store.reconcileStoppedBaselineAnalysisRuns(); store.reconcileStoppedInitialEvaluationRuns();
  store.reconcileStoppedWritingRuns(); store.reconcileStoppedReadersReportRuns(); store.reconcileStoppedEvaluationRewriteRuns();
  store.reconcileStoppedCustomAnalysisRuns();
}

function cancelQueued(kind: Kind, target: LaunchBook, launched: LaunchedTask) {
  if (kind === 'baseline-analysis' || kind === 'custom-analysis') {
    store.cancelWaitingBaselineAnalysis(target.bookId, launched.taskIntentId); capture!.owner.dequeue(launched.runRecordId);
  } else {
    const cancelled = store.cancelWaitingTask({ bookId: target.bookId, kind, ref: launched.taskIntentId });
    if (cancelled.dequeue !== null) capture!.owner.dequeue(cancelled.dequeue);
  }
}

async function baselineAnswers(): Promise<CapturedOrdinaryAnswer> {
  const fixture = await loadModelFixture(join(roots.codeRoot, 'tests', 'fixtures', 'model'), 'sample1-baseline-happy');
  const reflectionFixture = await loadModelFixture(join(roots.codeRoot, 'tests', 'fixtures', 'model'), 'sample1-baseline-transient-retry');
  const reflection = Array.from(reflectionFixture.entries.values()).find(entry =>
    entry.response?.kind === 'unit-result' && entry.response.text.includes('ai7.analysis.run-report-reflection-result/1'))?.response;
  expect(reflection).toBeDefined();
  return (request, message) => {
    // The ordinary clarification wrapper has its own physical digest; reuse the existing baseline response schedule
    // under the frozen unit identity, as the real-store composite transport tests do.
    const unit = parseUnitMessageHeader(message);
    return request.stage === 'run-report-reflection' ? reflection : request.stage === 'units' && unit !== null
      ? resolveFixtureEntry(fixture.entries, unit.ordinal, unitRequestDigest(BASELINE_PROMPT_CONTRACT_DIGEST, unit.ordinal, unit.unitDigest), request.attemptIndex)?.response
      : capturedMapAnswer(fixture.entries)(request, message);
  };
}

function expectBaselineAttribution(target: LaunchBook, committed: LaunchedTask, modelLabel: string | undefined): void {
  const attributionDb = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    expect(launchedRevisionModelLabels(attributionDb, store.inspectBaselineAnalysis(target.bookId).resultSetRevision!.revisionId)).toEqual({ modelLabel });
    expect(attributionDb.prepare('SELECT count(*) n FROM analysis_run_records WHERE task_intent_id = ?').get(committed.taskIntentId)?.n).toBe(1);
    expect(attributionDb.prepare('SELECT count(*) n FROM analysis_run_authorizations WHERE task_intent_id = ?').get(committed.taskIntentId)?.n).toBe(1);
    const admittedRuns = attributionDb.prepare(`SELECT DISTINCT run_record_id FROM analysis_run_states
      WHERE json_extract(canonical_json, '$.requestAdmission.data.event.kind') = 'admit'
      AND json_extract(canonical_json, '$.requestAdmission.data.event.request.requestId') IN (${capture!.requests.map(() => '?').join(',')})`)
      .all(...capture!.requests.map(request => request.requestId));
    expect(admittedRuns).toEqual([{ run_record_id: committed.runRecordId }]);
  }
  finally { attributionDb.close(); }
  const row = store.inspectBookTasks(target.bookId, () => null).groups.flatMap(group => group.items)
    .find(entry => entry.item.modelLabel === modelLabel);
  expect(row).toBeDefined();
}

function expectVanishedSelectionRefused(target: LaunchBook): void {
  const blocks = store.baselineAnalysisLedger.readWorkingBlocks(target.branchId);
  const first = blocks.find((block, index) => block.kind === 'paragraph' && blocks[index + 1]?.kind === 'paragraph')!;
  const gone = blocks.find(block => block.position === first.position + 1)!;
  const window = store.getManuscriptWindowAt(target.manuscriptId, target.branchId, { kind: 'block', blockId: first.blockId });
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: target.manuscriptId, branchId: target.branchId,
    baseRevisionId: window.revisionId, blockId: first.blockId, windowStartBlockId: window.blocks[0]!.blockId,
    baseBlockDigest: first.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: first.graphemes, toGrapheme: first.graphemes,
    insertText: '', structure: { kind: 'merge', mergedBlockId: gone.blockId, mergedBlockDigest: gone.digest } });
  expect(store.baselineAnalysisLedger.readWorkingBlocks(target.branchId).some(block => block.blockId === gone.blockId)).toBe(false);
  const moved = store.getManuscriptWindow(target.manuscriptId, target.branchId, null);
  expect(() => store.launchBaselineAnalysis({ bookId: target.bookId, clientCommandId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'],
    update: { mode: 'reanalyze-range', selectedRange: null, selectedBlocks: { fromBlockId: gone.blockId, toBlockId: gone.blockId } } }, policy))
    .toThrowError(expect.objectContaining({ code: 'ANALYSIS_SELECTED_RANGE_INVALID', message: expect.stringContaining('请重新选择') }));
  expect(store.getManuscriptWindow(target.manuscriptId, target.branchId, null).workingDigest).toBe(moved.workingDigest);
}

if (ONE_STEP_KINDS[subject].length > 0) describe.each(ONE_STEP_KINDS[subject])('%s one-step launch', (kind) => {
  it('relaunches a completed task with exactly the repeat request (#1656)', async () => {
    const target = await book(kind, true), answer = await lifecycleAnswers(kind); let first!: LaunchedTask; ordinary(request => answer(request, first.ledger.definition));
    first = command(kind, target, {})(); driveLaunchedLedgerRun(capture!.owner, first); await capture!.owner.whenIdle();
    expect(first.ledger.currentRunState(first.runRecordId)).toMatch(/^completed/u);
    const taskKind = kind === 'custom-analysis' ? 'baseline-analysis' : kind;
    const ended = store.inspectTaskPlan({ bookId: target.bookId, kind: taskKind, ref: first.taskIntentId });
    // 用时 with the requests and model once ended (#1670), and 「至少」 true: every addend of the estimate is a request the Run made.
    expect(ended.work).toMatchObject({ workingSince: null, finished: { requests: expect.any(Number), modelLabel: expect.any(String) } });
    expect(ended.work!.finished!.requests).toBeGreaterThanOrEqual(ended.estimate!.fewestRequests);
    const recipe = ended.relaunch!;
    // The relaunch preview reads the same estimate, now with the duration this completed Task measured.
    expect(store.previewTaskLaunch({ bookId: target.bookId, launch: { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID() } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'] }, policy).estimate)
      .toMatchObject({ parts: ended.estimate!.parts, fewestRequests: ended.estimate!.fewestRequests, durationMs: expect.any(Number) });
    expect(recipe.summary).toEqual(['按原来的要求重新开始一项新任务。']); expect(recipe.cancelsFirst).toBeNull();
    const repeat = store.repeatTaskRequest(target.bookId, { kind: taskKind, ref: first.taskIntentId });
    const { bookId: _book, relaunchOf: _source, ...request } = recipe.input;
    switch (repeat.kind) {
      case 'baseline-analysis': expect(request).toEqual(kind === 'custom-analysis' ? { dimensionId, update: repeat.update } : { goal: BASELINE_ANALYSIS_MODE_GOALS[repeat.update?.mode ?? 'first-baseline'], update: repeat.update }); break;
      case 'initial-evaluation': expect(request).toEqual({ materialIds: repeat.materialIds }); break;
      case 'readers-report': expect(request).toEqual({ template: repeat.template, materialIds: repeat.materialIds }); break;
      case 'evaluation-rewrite': expect(request).toEqual({ recordId: repeat.recordId }); break;
      case 'writing': expect(request).toEqual(repeat.request); break;
    }
    const next = commitLaunch(target, { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID() } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch']);
    expect(next.taskIntentId).not.toBe(first.taskIntentId);
  });

  if (kind === 'baseline-analysis' || kind === 'custom-analysis') it('refuses a source from the other analysis kind (#1656)', async () => {
    const target = await book(kind, true); ordinary(); const first = command(kind, target, {})();
    first.ledger.recordRunState(first.runRecordId, 'failed', { detail: '合成运行失败' });
    const source = store.inspectTaskPlan({ bookId: target.bookId, kind: 'baseline-analysis', ref: first.taskIntentId }).relaunch!.input.relaunchOf!;
    const input = { bookId: target.bookId, clientCommandId: randomUUID(), relaunchOf: source, update: null };
    expect(() => kind === 'baseline-analysis' ? store.launchCustomAnalysis({ ...input, dimensionId: randomUUID() }, policy) : store.launchBaselineAnalysis({ ...input, goal: BASELINE_ANALYSIS_TASK_GOAL }, policy))
      .toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
  });

  it.each([false, true])('relaunches a failed task and replays once, remembered=%s (#1656)', async remembered => {
    const target = await book(kind, true); ordinary();
    const first = command(kind, target, { reasoningEffort: 'high' })();
    const taskKind = kind === 'custom-analysis' ? 'baseline-analysis' : kind;
    const read = () => store.inspectTaskPlan({ bookId: target.bookId, kind: taskKind, ref: first.taskIntentId });
    expect(read().relaunch).toBeNull();
    first.ledger.recordRunState(first.runRecordId, 'failed', { detail: '合成运行失败' });
    const plan = read(); expect(plan.redo).toBeNull(); expect(plan.relaunch).not.toBeNull();
    const recipe = plan.relaunch!;
    const invalidCarry = { operation: recipe.operation, input: { ...recipe.input, redoOf: first.runRecordId, clientCommandId: randomUUID() } };
    expect(() => commitLaunch(target, invalidCarry as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'])).toThrowError(expect.objectContaining({ code: 'ANALYSIS_REDO_STALE' }));
    expect(recipe.cancelsFirst).toBeNull(); expect(recipe.input).not.toHaveProperty('redoOf');
    expect(recipe.input).not.toHaveProperty('clientCommandId'); expect(recipe.input).not.toHaveProperty('executionConfig');
    const { relaunchOf: _source, bookId: _book, ...editorial } = recipe.input;
    const expected = store.repeatTaskRequest(target.bookId, { kind: taskKind, ref: first.taskIntentId });
    if (expected.kind === 'writing') expect(editorial).toEqual(expected.request);
    if (expected.kind === 'readers-report') expect(editorial).toMatchObject({ template: expected.template, materialIds: expected.materialIds });
    // A remembered model that is gone starts nothing and gives way to no other (#1887); cleared, the role's own is used.
    if (remembered) expect(() => commitLaunch(target, { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID(), rememberedChoice: true,
      executionConfig: { modelConnectionId: randomUUID(), modelId: 'removed-relaunch-model' } } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'])).toThrowError(expect.objectContaining({ code: 'MODEL_CONNECTION_REMOVED' }));
    const launch = { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID(),
      executionConfig: remembered ? {} : { modelId: 'custom-relaunch-model', reasoningEffort: 'low' } } };
    if (launch.operation === 'launchReviewRun') throw new Error('unexpected review');
    const run = commitLaunch(target, launch as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch']);
    expect(run.taskIntentId).not.toBe(first.taskIntentId);
    const before = first.ledger.loadExecutionPlan(first.runRecordId), after = run.ledger.loadExecutionPlan(run.runRecordId);
    expect(after.promptContractDigest).toBe(before.promptContractDigest);
    expect(after.manifest.units.map(unit => unit.digest)).toEqual(before.manifest.units.map(unit => unit.digest));
    expect(run.ledger.frozenPlan(run.taskIntentId, after.planEnvelopeDigest).components['provider-resolution-plan']).toMatchObject({ executionRoute: remembered
      ? { model: store.getConfiguredModelRoleBinding('main-editorial')!.model } : { model: 'custom-relaunch-model', reasoningEffort: 'low' } });
    expect(run.launchNotice).toBeUndefined();
    expect(commitLaunch(target, launch as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch']).runRecordId).toBe(run.runRecordId);
    expect(() => commitLaunch(target, { ...launch, input: { ...launch.input, clientCommandId: randomUUID() } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch']))
      .toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE', message: '这项任务已经变化，请重新打开任务后再开始。' }));
    expect(capture!.requests).toHaveLength(0);
  });

  it.each(['interrupted', 'blocked-before-dispatch', 'restart-queued', 'paused-unstarted', 'paused', 'resumable', 'cancelled-after-start', 'outcome-unknown'] as const)('offers the right relaunch for %s without sending the old task (#1656)', async state => {
    const target = await book(kind, true); ordinary();
    const first = command(kind, target, {}, randomUUID(), false, state === 'cancelled-after-start'
      ? { removedSteps: [], disallowedAdaptations: ['safe-retry'], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 64000 } } : undefined)();
    const taskKind = kind === 'custom-analysis' ? 'baseline-analysis' : kind;
    if (state === 'cancelled-after-start' || state === 'paused' || state === 'resumable') first.ledger.recordRunState(first.runRecordId, 'executing', { detail: '合成已开始' });
    first.ledger.recordRunState(first.runRecordId, state === 'restart-queued' ? 'blocked-before-dispatch' : state === 'cancelled-after-start' ? 'cancelled' : state === 'outcome-unknown' ? 'resumable' : state === 'paused-unstarted' ? 'paused' : state,
      state === 'restart-queued' ? { reconciled: true, detail: 'AI7 上次关闭时这项任务还在等待运行名额，没有开始，也没有发送任何内容；重新启动后它不会自己开始。需要时请重新准备并开始。' } : { detail: '合成停止', ...(state === 'outcome-unknown' ? { stopReason: 'outcome-unknown' } : {}) });
    const plan = store.inspectTaskPlan({ bookId: target.bookId, kind: taskKind, ref: first.taskIntentId });
    if (state === 'outcome-unknown') { expect(plan.relaunch).toBeNull(); return; }
    const recipe = plan.relaunch!; expect(recipe).not.toBeNull();
    const blocked = state === 'blocked-before-dispatch' || state === 'restart-queued', stopped = state === 'paused-unstarted' || state === 'paused' || state === 'resumable', carries = state === 'cancelled-after-start' || state === 'paused' || state === 'resumable';
    expect(recipe.cancelsFirst?.operation ?? null).toBe(blocked ? taskKind === 'baseline-analysis' ? 'cancelWaitingBaselineAnalysis' : 'cancelWaitingTask' : stopped ? taskKind === 'baseline-analysis' ? 'cancelBaselineAnalysisRun' : 'controlTaskRun' : null);
    expect(recipe.summary).toEqual(blocked ? ['先取消这项尚未开始的任务，再重新开始。', '重新开始一项新任务，已完成的内容不会带入。'] : [...(stopped ? ['先取消这项未完成的任务，再重新开始。'] : []), carries ? kind === 'baseline-analysis' ? '重新开始一项新任务；可以沿用的已完成部分会保留，其余重新处理。' : '重新开始一项新任务，沿用原来的运行选项，内容重新处理。' : '重新开始一项新任务，已完成的内容不会带入。']);
    const launch = { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID(), executionConfig: { reasoningEffort: 'low' } } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'];
    if (recipe.cancelsFirst !== null) {
      const database = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
      try {
        const before = database.prepare('SELECT count(*) n FROM analysis_run_states').get();
        if (carries) expect(() => store.previewTaskLaunch({ bookId: target.bookId, launch }, policy)).toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_PREVIEW_CANCEL_REQUIRED', message: '先取消这项任务，才能查看重新开始后的计划。' }));
        else expect(store.previewTaskLaunch({ bookId: target.bookId, launch }, policy).units).toBeGreaterThan(0);
        expect(database.prepare('SELECT count(*) n FROM analysis_run_states').get()).toEqual(before);
        expect(first.ledger.currentRunState(first.runRecordId)).not.toBe('cancelled');
      } finally { database.close(); }
      expect(() => commitLaunch(target, { ...launch, input: { ...launch.input, relaunchOf: { ...recipe.input.relaunchOf!, cancelsFirst: false } } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch']))
        .toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
      expect(() => commitLaunch(target, launch)).toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
      if (recipe.cancelsFirst.operation === 'cancelWaitingBaselineAnalysis') store.cancelWaitingBaselineAnalysis(target.bookId, first.taskIntentId);
      else if (recipe.cancelsFirst.operation === 'cancelWaitingTask') store.cancelWaitingTask(recipe.cancelsFirst.input);
      else { controlLaunched(kind, target, first, 'cancel'); capture!.owner.cancelRun(first.runRecordId, first.ledger); await capture!.owner.whenIdle(); }
      expect(first.ledger.currentRunState(first.runRecordId)).toBe('cancelled');
    }
    const preview = state === 'cancelled-after-start' ? store.previewTaskLaunch({ bookId: target.bookId, launch }, policy) : null;
    const next = commitLaunch(target, launch);
    expect(next.taskIntentId).not.toBe(first.taskIntentId);
    if (state === 'cancelled-after-start') expect(recipe.input).toHaveProperty('redoOf', first.runRecordId);
    if (kind === 'baseline-analysis') expect(store.inspectAnalysisTask(target.bookId, next.taskIntentId).taskIntent?.redoOf?.runRecordId ?? null).toBe(carries ? first.runRecordId : null);
    if (preview !== null) {
      expect(preview.usage).toBe(store.inspectTaskPlan({ bookId: target.bookId, kind: taskKind, ref: next.taskIntentId }).service.usage);
      expect(next.ledger.loadExecutionPlan(next.runRecordId).editorEdits.disallowedAdaptations).toEqual(['safe-retry']);
      expect(next.ledger.loadExecutionPlan(next.runRecordId).runBudgetCeiling).toEqual({ kind: 'tokens', maxTotalTokens: 64000 });
    }
    expect(capture!.requests).toHaveLength(0);
  });

  it('declines a carrying preview until cancellation after six real checkpoints (#1656)', async () => {
    const target = await book(kind, true), answer = await lifecycleAnswers(kind); let first!: LaunchedTask;
    let reached!: () => void, release!: () => void, held = false;
    const ready = new Promise<void>(resolve => { reached = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    ordinary(request => answer(request, first.ledger.definition), { unitHold: async settled => { if (settled >= 5 && !held) { held = true; reached(); await gate; } } });
    first = command(kind, target, {}, randomUUID(), false, { removedSteps: [], disallowedAdaptations: ['safe-retry'], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 500000 } })();
    try {
      driveLaunchedLedgerRun(capture!.owner, first);
      await Promise.race([ready, capture!.owner.whenDone(first.runRecordId).then(() => { throw new Error('run-ended-before-six-checkpoints'); })]);
      const pause = controlLaunched(kind, target, first, 'pause'); capture!.owner.pauseRun(pause.runRecordId!, pause.ledger); release(); await capture!.owner.whenIdle();
      expect(first.ledger.currentRunState(first.runRecordId)).toBe('paused');
      expect(first.ledger.unitCheckpoints(first.runRecordId).filter(checkpoint => checkpoint.unit.closed.state === 'closed')).toHaveLength(6);
      const recipe = store.inspectTaskPlan({ bookId: target.bookId, kind: kind === 'custom-analysis' ? 'baseline-analysis' : kind, ref: first.taskIntentId }).relaunch!;
      expect(recipe.input).toHaveProperty('redoOf', first.runRecordId);
      expect(recipe.summary).toEqual(['先取消这项未完成的任务，再重新开始。', kind === 'baseline-analysis' ? '重新开始一项新任务；可以沿用的已完成部分会保留，其余重新处理。' : '重新开始一项新任务，沿用原来的运行选项，内容重新处理。']);
      const launch = { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID() } } as import('../../src/shared/protocol.js').TaskLaunchPreviewInput['launch'];
      const database = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
      try {
        const before = database.prepare('PRAGMA data_version').get();
        expect(() => store.previewTaskLaunch({ bookId: target.bookId, launch }, policy)).toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_PREVIEW_CANCEL_REQUIRED', message: '先取消这项任务，才能查看重新开始后的计划。' }));
        expect(database.prepare('PRAGMA data_version').get()).toEqual(before);
      } finally { database.close(); }
      const cancel = controlLaunched(kind, target, first, 'cancel'); capture!.owner.cancelRun(cancel.runRecordId!, cancel.ledger); await capture!.owner.whenIdle();
      expect(first.ledger.currentRunState(first.runRecordId)).toBe('cancelled');
      expect(store.previewTaskLaunch({ bookId: target.bookId, launch }, policy).units).toBeGreaterThan(0);
      const next = commitLaunch(target, launch); expect(next.taskIntentId).not.toBe(first.taskIntentId);
      expect(next.ledger.loadExecutionPlan(next.runRecordId).editorEdits.disallowedAdaptations).toEqual(['safe-retry']);
    } finally { release(); }
  });

  it('refuses the preview while a same-kind task is active instead of describing an unavailable launch', async () => {
    const target=await book(kind, true);ordinary();
    command(kind,target,{reasoningEffort:'high'},randomUUID(),false,undefined,'when-online')();
    const launch=launchRequest(kind,target,{reasoningEffort:'low'});
    const expectedCode=kind==='writing'?'WRITING_UNAVAILABLE':kind==='evaluation-rewrite'?'EVALUATION_REWRITE_UNAVAILABLE':'ANALYSIS_TASK_ACTIVE';
    expect(()=>store.previewTaskLaunch({bookId:target.bookId,launch},policy)).toThrowError(expect.objectContaining({code:expectedCode,message:expect.stringMatching(/等待|任务|运行/u)}));
    expect(capture!.requests).toHaveLength(0);
  });

  it('previews exactly the frozen editorial plan with selected references, range, sampling, retry and budget', async () => {
    const target = await book(kind, true), answer = await lifecycleAnswers(kind);
    let definition!: LaunchedTask['ledger']['definition'];
    ordinary(request => answer(request, definition));
    if (kind === 'baseline-analysis' || kind === 'custom-analysis') {
      const first = command(kind, target, { reasoningEffort: 'high' })(); definition = first.ledger.definition;
      driveLaunchedLedgerRun(capture!.owner, first); await capture!.owner.whenIdle();
    }
    let materialId: string | undefined;
    if (kind === 'writing' || kind === 'initial-evaluation' || kind === 'readers-report') {
      const path = join(roots.inputRoot, 'sample-reference.txt');
      await writeFile(path, store.baselineAnalysisLedger.readWorkingBlocks(target.branchId).filter(block=>block.kind==='paragraph').slice(0,2).map(block=>block.text).join('\n\n'));
      const preview = await store.previewLibraryMaterial(path);
      const item = await store.addLibraryMaterial({ previewId: preview.previewId, title: '样书背景资料', kind: 'document' });
      setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: target.bookId } } });
      setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
      store.startMaterialIndexing(); await store.settleMaterialIndexing(); materialId = item.materialId;
    }
    typeBeforeLaunch(target);
    const launch = launchRequest(kind, target, { modelId: 'account-future-model', reasoningEffort: 'high' }, randomUUID(), false,
      { removedSteps: kind==='baseline-analysis'?['assurance-sampling']:[], disallowedAdaptations: ['safe-retry'], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 12345 } }, 'idle');
    if (launch.operation==='launchWritingTask'||launch.operation==='launchInitialEvaluation'||launch.operation==='launchReadersReport') launch.input={...launch.input,materialIds:[materialId!]};
    if (launch.operation==='launchReadersReport') launch.input={...launch.input,template:'editorial'};
    if (launch.operation==='launchBaselineAnalysis'||launch.operation==='launchCustomAnalysis') {
      const selectedRange={startPosition:26,endPosition:43};
      if(launch.operation==='launchBaselineAnalysis')launch.input={...launch.input,goal:BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'],update:{mode:'reanalyze-range',selectedRange}};
      else launch.input={...launch.input,update:{mode:'reanalyze-range',selectedRange}};
    }
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try {
      const before=db.prepare('PRAGMA data_version').get(), window=store.getManuscriptWindow(target.manuscriptId,target.branchId,null);
      const preview=store.previewTaskLaunch({bookId:target.bookId,launch},policy);
      expect(db.prepare('PRAGMA data_version').get()).toEqual(before);
      expect(store.getManuscriptWindow(target.manuscriptId,target.branchId,null)).toEqual(window);
      const launched=commitLaunch(target,launch);
      const plan=store.inspectTaskPlan({bookId:target.bookId,kind:kind==='custom-analysis'?'baseline-analysis':kind,ref:launched.taskIntentId});
      expect(preview.steps).toEqual(plan.steps.map(step=>`${step.label}${step.removed?'（本次不做）':''}`));
      expect(preview.scope).toBe(plan.scope.process); expect(preview.reference).toEqual(plan.scope.reference);
      expect(preview.send).toBe(`${plan.scope.send}；${plan.service.send}`);
      if (kind !== 'custom-analysis') expect(preview.send).toContain('所选工序中的编辑任务说明'); expect(preview.usage).toBe(plan.service.usage);
      expect(preview.adaptations).toEqual(plan.boundary.adaptable.map(entry=>`${entry.label}：${entry.removed?'不允许':entry.askFirst?'先问我':'允许'}`));
      if(materialId!==undefined)expect(preview.reference.join('')).toContain('样书背景资料');
      if(kind==='readers-report')expect(preview.send).toContain('定稿的评估记录');
      if(kind==='baseline-analysis')expect(preview.steps).toContain('核对与抽检（本次不做）');
      // 预计 (#1670): the preview's estimate is the plan's; the ceiling is named without a figure, the disallowed retry and removed sample are not.
      expect(preview.estimate).toEqual(plan.estimate);
      expect(plan.estimate!.more).not.toContain('retry'); expect(plan.estimate!.more).not.toContain('sampling');
      expect(plan.estimate!.sentence).toContain('，用量到上限后不再发送新的请求；'); expect(plan.estimate!.sentence).not.toMatch(/12,345|tokens/u);
    } finally {db.close();}
  });

  it('drives concurrent choices to completion and keeps an earlier revision labelled after a later model runs', async () => {
    const a = await book(kind, true), b = await book(kind, true), answer = await lifecycleAnswers(kind);
    let definition!: LaunchedTask['ledger']['definition'];
    ordinary(request=>answer(request, definition));
    const first = command(kind, a, { modelId: 'account-future-a', reasoningEffort: 'high' })(); definition = first.ledger.definition;
    const other = command(kind, b, { modelId: 'account-future-b', reasoningEffort: 'low' })();
    const defaults = store.getConfiguredModelRoleBinding('main-editorial')!;
    store.selectMainRoleModel('opencode-go', defaults.model, 'off');
    driveLaunchedLedgerRun(capture!.owner, first); driveLaunchedLedgerRun(capture!.owner, other);
    await capture!.owner.whenIdle();
    expectProducedAttribution(kind, a, first, 'account-future-a@high'); expectProducedAttribution(kind, b, other, 'account-future-b@low');
    const previousRevision = first.ledger.inspect(a.bookId).resultSetRevision!.revisionId;
    if (kind === 'evaluation-rewrite') store.decideEvaluationRewrite(a.bookId, previousRevision, 'discard');
    const later = command(kind, a, { modelId: 'account-future-b', reasoningEffort: 'low' })(); definition = later.ledger.definition;
    driveLaunchedLedgerRun(capture!.owner, later); await capture!.owner.whenIdle();
    expectProducedAttribution(kind, a, later, 'account-future-b@low');
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try { expect(launchedRevisionModelLabels(db, previousRevision)).toEqual({ modelLabel: 'account-future-a@high' }); } finally { db.close(); }
    expect(capture!.wireRequests.some(request=>request.model==='account-future-a' && request.reasoning_effort==='high')).toBe(true);
    expect(capture!.wireRequests.some(request=>request.model==='account-future-b' && request.reasoning_effort==='low')).toBe(true);
  });
  // A plan read on the 启动栏 says who receives this task; the start is held to that (#1872, #1887).
  const PREVIEW_CHANGED = expect.objectContaining({ code: 'TASK_PREVIEW_CHANGED', message: expect.stringContaining('请重新看计划再开始') }) as Error;
  const resaveKey = () => { const { connectionName, credentialReference } = store.getModelServiceRouteConnection('opencode-go')!; store.saveModelServiceConnection(connectionName, credentialReference, 'ready', 'opencode-go'); };
  const requestsOf = (runRecordId: string) => capture!.requests.flatMap((request, index) => capture!.runRecordIds.get(request.requestId) === runRecordId ? [capture!.wireRequests[index]!.model] : []);

  it('starts under the plan just read whatever other option it carries, and refuses another recipient without a trace', async () => {
    const target = await book(kind, true), answer = await lifecycleAnswers(kind); let started: LaunchedTask | undefined;
    ordinary(request => answer(request, started!.ledger.definition));
    const launch = (more: object = {}) => { const request = launchRequest(kind, target, {}); return { ...request, input: { ...request.input, ...more } } as typeof request; };
    const read = (more: object = {}) => store.previewTaskLaunch({ bookId: target.bookId, launch: launch(more) }, policy).startReceipt!;
    const seen = read();
    expect(seen).toMatch(/^[0-9a-f]{64}$/u);
    // Neither a 用量 ceiling, a retry rule, a start time nor unsaved words makes the recipient another.
    typeBeforeLaunch(target);
    for (const same of [{}, { startWhen: 'idle' }, { startWhen: 'when-online' }, { planEdits: { removedSteps: [], disallowedAdaptations: ['safe-retry'], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 12345 } } }]) expect(read(same)).toBe(seen);
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try {
      const version = () => db.prepare('PRAGMA data_version').get();
      const refusedAfter = (change: () => void, previewed: string): string => {
        change();
        const before = version(), tasks = db.prepare('SELECT (SELECT count(*) FROM analysis_task_intents) intents, (SELECT count(*) FROM task_launch_snapshots) launches, (SELECT count(*) FROM manuscript_revisions) revisions').get();
        for (const _press of [1, 2]) expect(() => commitLaunch(target, launch({ previewed }))).toThrow(PREVIEW_CHANGED);
        expect([version(), db.prepare('SELECT (SELECT count(*) FROM analysis_task_intents) intents, (SELECT count(*) FROM task_launch_snapshots) launches, (SELECT count(*) FROM manuscript_revisions) revisions').get(), capture!.requests.length]).toEqual([before, tasks, 0]);
        const again = read();
        expect(again).not.toBe(previewed);
        return again;
      };
      const other = refusedAfter(() => store.selectMainRoleModel('opencode-go', 'account-future-b', 'off'), seen);
      const rekeyed = refusedAfter(resaveKey, other);
      // Read again, it starts once, for the recipient then shown; its own command answers the same after the next change.
      const request = launch({ previewed: rekeyed });
      started = commitLaunch(target, request);
      store.selectMainRoleModel('opencode-go', 'account-future-a', 'off');
      expect(commitLaunch(target, request)).toMatchObject({ repeated: true, runRecordId: started.runRecordId });
      driveLaunchedLedgerRun(capture!.owner, started); await capture!.owner.whenIdle();
      expect([...new Set(requestsOf(started.runRecordId))]).toEqual(['account-future-b']);
    } finally { db.close(); }
  });

  it('keeps a start no plan was read for, and an explicit choice beside a changed default', async () => {
    const target = await book(kind, true); ordinary();
    const explicit = { modelConnectionId: MODEL_SERVICE_CONNECTION_IDS['opencode-go'], modelId: 'account-future-a', reasoningEffort: 'high' };
    const request = launchRequest(kind, target, explicit), previewed = store.previewTaskLaunch({ bookId: target.bookId, launch: request }, policy).startReceipt!;
    store.selectMainRoleModel('opencode-go', 'account-future-b', 'off');
    const first = commitLaunch(target, { ...request, input: { ...request.input, previewed, startWhen: 'when-online' } } as typeof request);
    expect(first.ledger.loadExecutionPlan(first.runRecordId).productionBinding).toMatchObject({ model: 'account-future-a' });
    cancelQueued(kind, target, first);
    const unread = command(kind, target, {}, randomUUID(), false, undefined, 'when-online')();
    expect(unread.ledger.loadExecutionPlan(unread.runRecordId).productionBinding).toMatchObject({ model: 'account-future-b' });
    expect(capture!.requests).toHaveLength(0);
  });

  it('holds the real 启动栏 to the plan it showed: refuses visibly, stays refused, and starts once after another reading', async () => {
    const target = await book(kind, true); ordinary();
    const restoreDom = installMiniDom(); vi.stubGlobal('window', { setTimeout, clearTimeout, getSelection: () => null });
    const launch = launchRequest(kind, target, {}), { clientCommandId: _id, executionConfig: _choice, rememberedChoice: _remembered, ...input } = launch.input;
    const sent = vi.fn(async (request: object) => commitLaunch(target, { operation: launch.operation, input: request } as typeof launch)), onRecorded = vi.fn();
    const api = { [launch.operation]: sent, previewTaskLaunch: async (request: { launch: typeof launch }) => store.previewTaskLaunch({ ...request, bookId: target.bookId }, policy),
      inspectEvaluation: async () => ({ bookId: target.bookId, materials: { items: [], more: 0 }, market: { series: [] } }), getPreferences: async () => ({ version: 1, values: preferenceDefaults(), notice: null }),
      getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }) };
    const bar = mountLaunchBar({ api: api as never, request: { operation: launch.operation, bookId: target.bookId, title: '任务', input } as never, interrupted: false, setStatus: vi.fn(), settle: async () => true, onRecorded, openRun: vi.fn(),
      errorMessage: (error, fallback) => (error as Error).message || fallback, errorCode: error => (error as { code?: string }).code ?? null });
    try {
      document.body.append(...bar.body, ...bar.bar);
      const find = (selector: string) => miniDocument.querySelector(selector)!, problem = () => find('.task-bar-refusal').textContent, plan = () => find('.task-launch-estimate').textContent;
      await vi.waitFor(() => expect(find('[data-task-drawer-control="launch"]').disabled).toBe(false));
      await bar.openPlan();
      expect(plan()).toContain('发往');
      store.selectMainRoleModel('opencode-go', 'account-future-b', 'off');
      // Another option changed meanwhile: the plan reads stale, and the recipients it named are still the ones the start is held to.
      const budget = find('[data-task-launch-option="budget"]'); budget.value = '50000'; budget.dispatchEvent({ type: 'change', bubbles: true });
      await bar.start();
      expect([sent.mock.calls.length, problem(), plan().includes('发往'), plan().includes('请重新看计划再开始')]).toEqual([1, expect.stringContaining('请重新看计划再开始'), false, true]);
      await bar.start();
      expect([sent.mock.calls.length, onRecorded.mock.calls.length, capture!.requests.length]).toEqual([1, 0, 0]);
      await bar.openPlan();
      expect([problem(), plan()]).toEqual(['', expect.stringContaining('account-future-b')]);
      await bar.start();
      expect([problem(), onRecorded.mock.calls.length, sent.mock.calls.length]).toEqual(['', 1, 2]);
    } finally { bar.dispose(); vi.unstubAllGlobals(); restoreDom(); }
  });

  it('previews current manuscript and options without writing a task or checkpoint', async () => {
    const target = await book(kind, true); ordinary(); typeBeforeLaunch(target);
    const launch = launchRequest(kind, target, { modelId: 'account-future-model', reasoningEffort: 'high' }, randomUUID(), false,
      { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 12345 } });
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try {
      const before = db.prepare('PRAGMA data_version').get();
      const window = store.getManuscriptWindow(target.manuscriptId, target.branchId, null);
      const preview = store.previewTaskLaunch({ bookId: target.bookId, launch }, policy);
      expect(preview.units).toBeGreaterThan(0); expect(preview.steps.length).toBeGreaterThan(0);
      expect(preview.scope).toContain('阅读范围'); expect(preview.send).toContain('发往'); expect(preview.usage).toContain('12,345');
      expect(db.prepare('PRAGMA data_version').get()).toEqual(before);
      expect(store.getManuscriptWindow(target.manuscriptId, target.branchId, null)).toEqual(window);
      expect(capture!.requests).toHaveLength(0);
    } finally { db.close(); }
  });

  it('replays the original cancelled command after a newer task exists', async () => {
    const target = await book(kind, true); ordinary();
    const firstCommand = command(kind, target, { reasoningEffort: 'high' }, randomUUID(), false, undefined, 'when-online');
    const first = firstCommand(); cancelQueued(kind, target, first);
    const second = command(kind, target, { reasoningEffort: 'low' }, randomUUID(), false, undefined, 'when-online')();
    expect(firstCommand()).toMatchObject({ repeated: true, runRecordId: first.runRecordId, taskIntentId: first.taskIntentId });
    expect(store.executionLedgerForRun(first.runRecordId).currentRunState(first.runRecordId)).toBe('cancelled');
    expect(second.ledger.currentRunState(second.runRecordId)).toBe('awaiting-connectivity');
    expect(capture!.requests).toHaveLength(0);
  });

  it('restores a launch queued behind two active tasks after restart without replay', async () => {
    const firstBook = await book(kind, true), secondBook = await book(kind, true), queuedBook = await book(kind, true), answer = await lifecycleAnswers(kind);
    let definition!: LaunchedTask['ledger']['definition'], ready!: () => void, release!: () => void, held = 0;
    const reached = new Promise<void>(resolve=>{ ready=resolve; }), gate = new Promise<void>(resolve=>{ release=resolve; });
    const schedule: CapturedOrdinaryAnswer = request=>answer(request, definition);
    ordinary(schedule, { capacity: 2, unitHold: async () => { held += 1; if (held===2) ready(); await gate; } });
    try {
      for (const target of [firstBook, secondBook]) {
        const launched = command(kind, target, { reasoningEffort: 'low' }, randomUUID(), false,
          { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 500_000 } })();
        definition = launched.ledger.definition; driveLaunchedLedgerRun(capture!.owner, launched);
      }
      await reached;
      const queued = command(kind, queuedBook, { modelId: 'account-future-model', reasoningEffort: 'high' })();
      driveLaunchedLedgerRun(capture!.owner, queued);
      expect(capture!.owner.queuePosition(queued.runRecordId)).not.toBeNull();
      const stopping = capture!.owner.dispose(); release(); await stopping;
      await restart(schedule); reconcileAll();
      for (const pending of store.pendingLaunchedLedgerRuns()) driveLaunchedLedgerRun(capture!.owner, pending);
      await capture!.owner.whenIdle();
      expect(store.executionLedgerForRun(queued.runRecordId).currentRunState(queued.runRecordId)).toMatch(/^completed/u);
      expectProducedAttribution(kind, queuedBook, queued, 'account-future-model@high');
      expect(capture!.wireRequests.length).toBeGreaterThan(0);
      expect(capture!.wireRequests.some(request => request.messages.some(message => message.role === 'system' && message.content.includes(INSTRUCTION)))).toBe(kind !== 'custom-analysis');
      expect(capture!.wireRequests.every(request=>request.model==='account-future-model' && request.reasoning_effort==='high')).toBe(true);
    } finally { release(); }
  });

  it.each(['now', 'idle', 'when-online'] as const)('restores an unadmitted %s launch after restart without a replay', async timing => {
    const target = await book(kind, true), answer = await lifecycleAnswers(kind); let definition!: LaunchedTask['ledger']['definition'];
    const schedule: CapturedOrdinaryAnswer = request => answer(request, definition);
    ordinary(schedule);
    const first = command(kind, target, { modelId: 'account-future-model', reasoningEffort: 'high' }, randomUUID(), false, undefined, timing)();
    definition = first.ledger.definition;
    await restart(schedule); reconcileAll();
    capture!.owner.setBackgroundIdle(false);
    for (const pending of store.pendingLaunchedLedgerRuns()) driveLaunchedLedgerRun(capture!.owner, pending);
    if (timing === 'idle') {
      expect(capture!.owner.queuePosition(first.runRecordId)).not.toBeNull();
      capture!.owner.setBackgroundIdle(true);
    } else if (timing === 'when-online') {
      expect(capture!.requests).toHaveLength(0);
      const waiting = store.waitingTaskRuns(target.bookId)[0]!;
      expect(waiting.kind).not.toBe('review-run');
      capture!.owner.admitAndDispatch(first.runRecordId, store.executionLedgerForRun(first.runRecordId), { afterReconnectPreflight: true });
    }
    await capture!.owner.whenIdle();
    expect(store.executionLedgerForRun(first.runRecordId).currentRunState(first.runRecordId)).toMatch(/^completed/u);
    expectProducedAttribution(kind, target, first, 'account-future-model@high');
    expect(capture!.wireRequests.length).toBeGreaterThan(0);
    expect(capture!.wireRequests.every(request=>request.model==='account-future-model' && request.reasoning_effort==='high')).toBe(true);
  });

  it.each(['now', 'idle', 'when-online'] as const)('cancels a restored %s launch through its waiting control', async timing => {
    const target = await book(kind, true); ordinary();
    const first = command(kind, target, { reasoningEffort: 'high' }, randomUUID(), false, undefined, timing)();
    await restart(); reconcileAll(); capture!.owner.freezeQueue(true);
    for (const pending of store.pendingLaunchedLedgerRuns()) driveLaunchedLedgerRun(capture!.owner, pending);
    cancelQueued(kind, target, first); capture!.owner.freezeQueue(false); capture!.owner.setBackgroundIdle(true);
    await capture!.owner.whenIdle();
    expect(store.executionLedgerForRun(first.runRecordId).currentRunState(first.runRecordId)).toBe('cancelled');
    expect(capture!.requests).toHaveLength(0);
  });
  it.each([false, true].flatMap(instruction => (['cancel', 'pause', 'restart'] as const).map(action => ({ instruction, action }))))('releases an ordinary-production launched task after $action (instruction=$instruction)', async ({ action, instruction }) => {
    const test = await launchedLifecycle(kind, instruction);
    try {
      await test.reached;
      expect(capture!.wireRequests.length).toBeGreaterThan(0);
      expect(capture!.wireRequests.some(request => request.messages.some(message => message.role === 'system' && message.content.includes(INSTRUCTION)))).toBe(instruction && kind !== 'custom-analysis');
      expect(capture!.wireRequests.every(request=>request.model==='account-future-model' && request.reasoning_effort==='high')).toBe(true);
      if (action === 'restart') {
        const stopping = capture!.owner.dispose(); test.release(); await stopping;
        await restart(test.schedule);
        store.reconcileStoppedBaselineAnalysisRuns(); store.reconcileStoppedCustomAnalysisRuns(); store.reconcileStoppedWritingRuns();
        store.reconcileStoppedInitialEvaluationRuns(); store.reconcileStoppedReadersReportRuns(); store.reconcileStoppedEvaluationRewriteRuns();
        const replay = store.executionLedgerForRun(test.launched.runRecordId);
        if (replay.currentRunState(test.launched.runRecordId) === 'resumable') {
          driveLaunchedLedgerRun(capture!.owner, { runRecordId: test.launched.runRecordId, ledger: replay });
          await capture!.owner.whenIdle();
          expect(replay.currentRunState(test.launched.runRecordId)).toMatch(/^completed/u);
        } else expect(replay.currentRunState(test.launched.runRecordId)).toBe('interrupted');
      } else {
        const controlled = controlLaunched(kind, test.target, test.launched, action);
        if (action === 'cancel') capture!.owner.cancelRun(controlled.runRecordId!, controlled.ledger);
        else capture!.owner.pauseRun(controlled.runRecordId!, controlled.ledger);
        test.release(); await capture!.owner.whenIdle();
        expect(controlled.ledger.currentRunState(controlled.runRecordId!)).toBe(action === 'cancel' ? 'cancelled' : 'paused');
        if (action === 'pause') {
          const alternative = store.getModelServiceRouteConnection('deepseek-open-platform') ?? store.saveModelServiceConnection('另一渠道', null, 'needs-attention', 'deepseek-open-platform');
          store.saveModelServiceConnection(alternative.connectionName, alternative.credentialReference, 'ready', 'deepseek-open-platform');
          store.selectMainRoleModel('deepseek-open-platform', alternative.binding.modelId, 'off');
          const sent = capture!.wireRequests.length;
          driveLaunchedLedgerRun(capture!.owner, test.launched); await capture!.owner.whenIdle();
          expect(capture!.wireRequests).toHaveLength(sent);
          const resumed = controlLaunched(kind, test.target, test.launched, 'resume');
          capture!.owner.resumeOrQueue(resumed.runRecordId!, resumed.ledger); await capture!.owner.whenIdle();
          expect(controlled.ledger.currentRunState(controlled.runRecordId!)).toMatch(/^completed/u);
        } else {
          const relaunched = command(kind, test.target, { modelId: 'account-future-model', reasoningEffort: 'high' })();
          driveLaunchedLedgerRun(capture!.owner, relaunched); await capture!.owner.whenIdle();
          expect(relaunched.ledger.currentRunState(relaunched.runRecordId)).toMatch(/^completed/u);
          expectProducedAttribution(kind, test.target, relaunched, 'account-future-model@high');
        }
      }
      expect(capture!.owner.busy).toBe(false);
      expect(capture!.wireRequests.every(request=>request.model==='account-future-model' && request.reasoning_effort==='high')).toBe(true);
    } finally { test.release(); }
  });

  it('queues an offline launch in the same snapshot and preserves cancellation and replay without a send', async () => {
    const target = await book(kind, true); ordinary();
    const defaults = store.getConfiguredModelRoleBinding('main-editorial')!;
    const config = { modelId: defaults.model, reasoningEffort: 'high' }, clientCommandId = randomUUID();
    // Connectivity is service context, outside the command's identity; retrying after reconnect returns the original wait.
    const first = command(kind, target, config, clientCommandId, false, undefined, 'now', 'when-online')();
    expect(first.ledger.currentRunState(first.runRecordId)).toBe('awaiting-connectivity');
    expect(first.waitingForNetwork).toBe(true);
    expect(first.launchNotice).toBeUndefined();
    driveLaunchedLedgerRun(capture!.owner, first);
    expect(capture!.requests).toHaveLength(0);
    store.selectMainRoleModel('opencode-go', defaults.model, 'off');
    const replay = command(kind, target, config, clientCommandId)();
    expect(replay).toMatchObject({ repeated: true, runRecordId: first.runRecordId });
    expect(replay.ledger.currentRunState(first.runRecordId)).toBe('awaiting-connectivity');
    const waiting = store.waitingTaskRuns(target.bookId)[0]!;
    expect(store.taskPreflightDrift(waiting)).toEqual([]);
    expect(replay.ledger.loadExecutionPlan(first.runRecordId).productionBinding?.reasoningEffort).toBe('high');
    if (waiting.kind === 'baseline-analysis') store.cancelWaitingBaselineAnalysis(target.bookId, waiting.ref);
    else store.cancelWaitingTask({ bookId: target.bookId, kind: waiting.kind, ref: waiting.ref });
    expect(replay.ledger.currentRunState(first.runRecordId)).toBe('cancelled');
    driveLaunchedLedgerRun(capture!.owner, command(kind, target, config, clientCommandId)());
    expect(capture!.requests).toHaveLength(0);
  });

  it('freezes concurrent choices, launches no approval-only records and replays after settings change', async () => {
    const a = await book(kind, true), b = await book(kind, true), fallbackBook = await book(kind, true);
    ordinary();
    const defaults = store.getConfiguredModelRoleBinding('main-editorial')!;
    const alternative = store.getModelServiceRouteConnection('deepseek-open-platform')
      ?? store.saveModelServiceConnection('另一渠道', null, 'needs-attention', 'deepseek-open-platform');
    store.saveModelServiceConnection(alternative.connectionName, alternative.credentialReference, 'ready', 'deepseek-open-platform');
    seedModelEfforts(store, 'deepseek-open-platform', { 'account-future-model': ['low'] });
    const current = typeBeforeLaunch(a);
    const clientCommandId = randomUUID();
    const firstCommand = command(kind, a, { modelId: defaults.model, reasoningEffort: 'high' }, clientCommandId, false,
      { removedSteps: [], disallowedAdaptations: kind === 'custom-analysis' ? ['safe-retry'] : [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 50_000 } }, 'idle');
    const secondCommand = command(kind, b, { modelConnectionId: alternative.connectionId, modelId: 'account-future-model', reasoningEffort: 'low' });
    const [first, second] = await Promise.all([Promise.resolve().then(firstCommand), Promise.resolve().then(secondCommand)]);
    expect(first.runRecordId).not.toBe(second.runRecordId);
    expect(first.ledger.inspect(a.bookId).authorization?.startWhen).toBe('idle');
    expect(second.ledger.inspect(b.bookId).authorization?.startWhen).toBe('now');
    expect(first.ledger.loadExecutionPlan(first.runRecordId).checkpoint.journalSequence).toBe(current.journalSequence);
    expect(first.ledger.loadExecutionPlan(first.runRecordId).checkpoint.revisionDigest).toBe(current.workingDigest);
    expect(first.ledger.loadExecutionPlan(first.runRecordId).runBudgetCeiling).toEqual({ kind: 'tokens', maxTotalTokens: 50_000 });
    expect(first.ledger.inspect(a.bookId).planVersion!.edits.disallowedAdaptations).toEqual(kind === 'custom-analysis' ? ['safe-retry'] : []);
    expect(first.ledger.loadExecutionPlan(first.runRecordId).productionBinding).toMatchObject({ model: defaults.model, reasoningEffort: 'high' });
    expect(second.ledger.loadExecutionPlan(second.runRecordId).productionBinding).toMatchObject({ model: 'account-future-model', reasoningEffort: 'low' });
    expect(second.ledger.inspect(b.bookId).providerResolutionPlan?.remoteBinding?.credentialReference).toBe(alternative.credentialReference);
    expect(store.getConfiguredModelRoleBinding('main-editorial')).toEqual(defaults);
    for (const [target, launched, effort] of [[a, first, 'high'], [b, second, 'low']] as const) expectTaskAttribution(kind, target, launched, effort);
    store.selectMainRoleModel('opencode-go', defaults.model, 'off');
    expect(firstCommand()).toMatchObject({ repeated: true, runRecordId: first.runRecordId, taskIntentId: first.taskIntentId });
    expect(() => command(kind, a, { modelId: defaults.model, reasoningEffort: 'low' }, clientCommandId)()).toThrowError(expect.objectContaining({
      code: 'TASK_LAUNCH_COMMAND_CHANGED', message: expect.stringContaining('请重新发起'),
    }));
    expectLaunchAuthorityOnly(kind, [first, second]);
    await restart();
    store.reconcileStoppedBaselineAnalysisRuns(); store.reconcileStoppedInitialEvaluationRuns();
    store.reconcileStoppedWritingRuns(); store.reconcileStoppedReadersReportRuns(); store.reconcileStoppedEvaluationRewriteRuns();
    store.reconcileStoppedCustomAnalysisRuns();
    const recovered = firstCommand();
    expect(recovered).toMatchObject({ repeated: true, runRecordId: first.runRecordId });
    expect(recovered.ledger.currentRunState(recovered.runRecordId)).toBe('authorized');
    expect(recovered.ledger.loadExecutionPlan(recovered.runRecordId).productionBinding).toMatchObject({ model: defaults.model, reasoningEffort: 'high' });
    const goneConnection = await previousConnectionId(store.getModelServiceConnections().map(connection => connection.connectionId));
    expect(store.getModelServiceConnections().some(connection => connection.connectionId === goneConnection)).toBe(false);
    expect(() => command(kind, fallbackBook, { modelConnectionId: goneConnection, modelId: defaults.model }, randomUUID(), true)()).toThrowError(expect.objectContaining({ code: 'MODEL_CONNECTION_REMOVED' }));
    const cleared = command(kind, fallbackBook, {}, randomUUID())();
    expect(cleared.ledger.loadExecutionPlan(cleared.runRecordId).productionBinding).toMatchObject({ model: defaults.model });
    expect(capture!.requests).toHaveLength(0);
  });
});

if (subject === 'lifecycle') {
it('labels a legacy prepared-and-authorized result from its producing plan without a launch snapshot', async () => {
  const target = await book('baseline-analysis'), answer = await lifecycleAnswers('baseline-analysis');
  ordinary(request=>answer(request, store.baselineAnalysisLedger.definition));
  const ledger=store.baselineAnalysisLedger;
  let prepared=ledger.prepare({ phase:'start', bookId:target.bookId, goal:BASELINE_ANALYSIS_TASK_GOAL, update:null, reconfirm:false, launchPolicy:capture!.policy });
  while(!prepared.done) prepared=ledger.prepare({phase:'advance',workId:prepared.workId!});
  const plan=prepared.projection!;
  const authorized=ledger.authorize(target.bookId,plan.taskIntent!.taskIntentId,plan.planEnvelope!.digest);
  capture!.owner.admitOrQueue(authorized.dispatchRunRecordId!,ledger);await capture!.owner.whenIdle();
  const expected=markModelLabels(capture!.launch.live).modelLabel;
  expect(expected).toEqual(expect.any(String));
  expect(ledger.inspect(target.bookId).taskOutcome!.report!.modelLabel).toBe(expected);
  const db=new DatabaseSync(join(roots.dataRoot,'store','ai7.sqlite'),{readOnly:true});
  try {expect(db.prepare('SELECT count(*) n FROM task_launch_snapshots').get()?.n).toBe(0);expect(launchedRevisionModelLabels(db,ledger.inspect(target.bookId).resultSetRevision!.revisionId)).toEqual({modelLabel:expected});}finally{db.close();}
});

it('drives two different kinds on the same Book without crossing their launched bindings', async () => {
  const target = await book('baseline-analysis');
  const baseline = await lifecycleAnswers('baseline-analysis'), writing = await lifecycleAnswers('writing');
  const jobs: Array<{ launched: LaunchedTask; answer: Awaited<ReturnType<typeof lifecycleAnswers>> }> = [];
  ordinary((request) => {
    const selected = request.stage === 'run-report-reflection' ? jobs[0] : jobs.find(({ launched }) => {
      const definition = launched.ledger.definition;
      return [definition.promptContractDigest, definition.clarificationBase?.promptContractDigest,
        definition.crossUnit?.promptContractDigest, definition.assurance?.promptContractDigest].includes(request.contractDigest);
    });
    if (selected === undefined) throw new Error('cross-kind-response-contract-unmatched');
    return selected.answer(request, selected.launched.ledger.definition);
  });
  const first = command('baseline-analysis', target, { modelId: 'account-baseline', reasoningEffort: 'high' })();
  const second = command('writing', target, { modelId: 'account-writing', reasoningEffort: 'low' })();
  jobs.push({ launched: first, answer: baseline }, { launched: second, answer: writing });
  driveLaunchedLedgerRun(capture!.owner, first); driveLaunchedLedgerRun(capture!.owner, second); await capture!.owner.whenIdle();
  expectProducedAttribution('baseline-analysis', target, first, 'account-baseline@high');
  expectProducedAttribution('writing', target, second, 'account-writing@low');
  expectTaskAttribution('baseline-analysis', target, first, 'high'); expectTaskAttribution('writing', target, second, 'low');
  expect(capture!.wireRequests.some(request=>request.model==='account-baseline' && request.reasoning_effort==='high')).toBe(true);
  expect(capture!.wireRequests.some(request=>request.model==='account-writing' && request.reasoning_effort==='low')).toBe(true);
});

it('reconnects a committed baseline launch after restart once and retains actual request, report and task attribution', async () => {
  const target = await book('baseline-analysis');
  ordinary();
  const clientCommandId = randomUUID();
  const launch = command('baseline-analysis', target, { modelId: 'account-future-model', reasoningEffort: 'high' }, clientCommandId, false, undefined, 'when-online');
  const committed = launch();
  const defaults = store.getConfiguredModelRoleBinding('main-editorial')!;
  store.selectMainRoleModel('opencode-go', defaults.model, 'off');
  const changedDefaults = store.getConfiguredModelRoleBinding('main-editorial');
  await restart(await baselineAnswers());
  store.reconcileStoppedBaselineAnalysisRuns();
  const replay = launch();
  expect(replay).toMatchObject({ repeated: true, runRecordId: committed.runRecordId });
  expect(replay.ledger.currentRunState(replay.runRecordId)).toBe('awaiting-connectivity');
  const waiting = store.waitingTaskRuns(target.bookId)[0]!;
  expect(waiting.kind).toBe('baseline-analysis');
  expect(store.taskPreflightDrift(waiting)).toEqual([]);
  if (waiting.kind === 'review-run') throw new Error('expected-ledger-wait');
  capture!.owner.admitAndDispatch(replay.runRecordId, store.waitingRunLedger({ ...waiting, kind: waiting.kind }), { afterReconnectPreflight: true });
  driveLaunchedLedgerRun(capture!.owner, replay); driveLaunchedLedgerRun(capture!.owner, replay);
  await capture!.owner.whenIdle();
  const report = store.inspectBaselineAnalysis(target.bookId).taskOutcome!.report!;
  expect(report.modelLabel).toBe('account-future-model@high');
  expectBaselineAttribution(target, committed, report.modelLabel);
  expect(capture!.requests.some(request => request.stage === 'cross-unit-reduction')).toBe(true);
  expect(capture!.wireRequests.length).toBeGreaterThan(0);
  expect(capture!.wireRequests.every(request => request.model === 'account-future-model' && request.reasoning_effort === 'high')).toBe(true);
  const sent = capture!.wireRequests.length;
  driveLaunchedLedgerRun(capture!.owner, launch()); await capture!.owner.whenIdle();
  expect(capture!.wireRequests).toHaveLength(sent);
  expect(store.getConfiguredModelRoleBinding('main-editorial')).toEqual(changedDefaults);
  expectVanishedSelectionRefused(target);
  expect(capture!.wireRequests).toHaveLength(sent);
});

it('records a development-ci launch without a route and lets the existing admission owner explain the blocked run', async () => {
  await setupOwner!.dispose();
  store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  setupOwner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger,
    launchPolicy: policy, fixture: null, secretResolver: { resolve: async () => null } });
  const target = await book('baseline-analysis');
  recordMissingCredentialConnection(store, '本地检查缺少凭据');
  const launched = store.launchBaselineAnalysis({ bookId: target.bookId, clientCommandId: randomUUID(),
    goal: BASELINE_ANALYSIS_TASK_GOAL, update: null }, policy);
  driveLaunchedLedgerRun(setupOwner, launched);
  await setupOwner.whenIdle();
  const result = store.inspectBaselineAnalysis(target.bookId);
  expect(result.taskIntent?.taskIntentId).toBe(launched.taskIntentId);
  expect(result.run?.state).toBe('blocked-before-dispatch');
  expect(result.authorization).not.toBeNull();
  expect(result.planRevisions).toHaveLength(0);
});

it.each([
  { instruction: INSTRUCTION, exemptions: false, words: '编辑任务说明' },
  { instruction: '', exemptions: true, words: '豁免规则' },
  { instruction: INSTRUCTION, exemptions: true, words: '编辑任务说明和豁免规则' },
])('names $words from frozen procedure content in equal preview and launch plans', async ({ instruction, exemptions, words }) => {
  const target = await book('initial-evaluation'); ordinary();
  selectInstruction('initial-evaluation', target.bookId, instruction, exemptions);
  const launch = launchRequest('initial-evaluation', target, { reasoningEffort: 'high' });
  const preview = store.previewTaskLaunch({ bookId: target.bookId, launch }, policy);
  const committed = commitLaunch(target, launch);
  const plan = store.inspectTaskPlan({ bookId: target.bookId, kind: 'initial-evaluation', ref: committed.taskIntentId });
  expect(preview.send).toBe(`${plan.scope.send}；${plan.service.send}`);
  expect(plan.scope.send).toContain(`所选工序中的${words}`);
  if (instruction === '') expect(plan.scope.send).not.toContain('编辑任务说明');
  if (!exemptions) expect(plan.scope.send).not.toContain('豁免规则');
});


// A completed first task warms the actual kind cache before a different service is chosen.
describe.each([...KINDS.map(kind => ({ kind, references: 'none' })),
  { kind: 'initial-evaluation' as const, references: 'material' },
  { kind: 'initial-evaluation' as const, references: 'series' }])('$kind $references preview execution (#1491)', ({ kind, references }) => {
  it('binds both previews and the frozen waiting plan to this start after another service completed', async () => {
    const target = await book(kind, true), answer = await lifecycleAnswers(kind);
    let definition!: LaunchedTask['ledger']['definition'];
    ordinary(request => answer(request, definition), { seriesScopeGuard: id => store.seriesScopeGuard(id) });
    let materialId: string | undefined, seriesId: string | undefined;
    if (references === 'material') {
      const path = join(roots.inputRoot, 'sample-preview-reference.txt');
      await writeFile(path, store.baselineAnalysisLedger.readWorkingBlocks(target.branchId).filter(block => block.kind === 'paragraph').slice(0, 2).map(block => block.text).join('\n\n'));
      const preview = await store.previewLibraryMaterial(path);
      materialId = (await store.addLibraryMaterial({ previewId: preview.previewId, title: '样书预览参考', kind: 'document' })).materialId;
      setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: target.bookId } } });
      setLibraryDecision(store, { materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
      store.startMaterialIndexing(); await store.settleMaterialIndexing();
    }
    if (references === 'series') seriesId = makeJ13Series(store, target.bookId);
    const request = (config: RuntimeExecutionConfig, when: 'now' | 'idle') => {
      const launch = launchRequest(kind, target, config, randomUUID(), false, undefined, when);
      if (launch.operation === 'launchInitialEvaluation') launch.input = { ...launch.input,
        ...(materialId === undefined ? {} : { materialIds: [materialId] }), ...(seriesId === undefined ? {} : { seriesId }) };
      return launch;
    };
    const first = commitLaunch(target, request({ modelId: 'service-a-model', reasoningEffort: 'high' }, 'now'));
    definition = first.ledger.definition;
    driveLaunchedLedgerRun(capture!.owner, first); await capture!.owner.whenIdle();
    expect(first.ledger.currentRunState(first.runRecordId)).toMatch(/^completed/u);
    expect(capture!.wireRequests.some(wire => wire.model === 'service-a-model' && wire.reasoning_effort === 'high')).toBe(true);
    if (kind === 'evaluation-rewrite') store.decideEvaluationRewrite(target.bookId, first.ledger.inspect(target.bookId).resultSetRevision!.revisionId, 'discard');
    const connection = store.getModelServiceRouteConnection('deepseek-open-platform')
      ?? store.saveModelServiceConnection('本次预览 B', null, 'needs-attention', 'deepseek-open-platform');
    const ready = store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', 'deepseek-open-platform');
    seedModelEfforts(store, 'deepseek-open-platform', { 'service-b-first': ['high'], 'service-b-second': ['low'] });
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try {
      const original = db.prepare('SELECT component, canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? ORDER BY component').all(first.taskIntentId);
      const one = request({ modelConnectionId: ready.connectionId, modelId: 'service-b-first', reasoningEffort: 'high' }, 'idle');
      const two = request({ modelConnectionId: ready.connectionId, modelId: 'service-b-second', reasoningEffort: 'low' }, 'idle');
      const previewOne = store.previewTaskLaunch({ bookId: target.bookId, launch: one }, policy);
      const previewTwo = store.previewTaskLaunch({ bookId: target.bookId, launch: two }, policy);
      expect(previewOne.send).toContain('DeepSeek 开放平台 · service-b-first@high');
      expect(previewTwo.send).toContain('DeepSeek 开放平台 · service-b-second@low');
      expect(previewTwo.send).not.toBe(previewOne.send);
      const off = request({ modelConnectionId: ready.connectionId, modelId: 'service-b-second', reasoningEffort: 'off' }, 'idle');
      expect(store.previewTaskLaunch({ bookId: target.bookId, launch: off }, policy).send).not.toContain('@off');
      const launched = commitLaunch(target, two);
      const input = { bookId: target.bookId, kind: kind === 'custom-analysis' ? 'baseline-analysis' as const : kind, ref: launched.taskIntentId };
      const frozen = store.inspectTaskPlan(input);
      expect(previewTwo.send).toBe(`${frozen.scope.send}；${frozen.service.send}`);
      expect(previewTwo.steps).toEqual(frozen.steps.map(step => `${step.label}${step.removed ? '（本次不做）' : ''}`));
      expect(previewTwo.usage).toBe(frozen.service.usage);
      expect(previewTwo.reference).toEqual(frozen.scope.reference);
      const provider = JSON.parse(String(db.prepare("SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'provider-resolution-plan'").get(launched.taskIntentId)!.canonical_json));
      expect(provider.executionRoute).toMatchObject({ kind: 'deepseek-open-platform', model: 'service-b-second', reasoningEffort: 'low' });
      store.selectMainRoleModel('opencode-go', 'deepseek-v4.1-flash', 'off');
      const waiting = store.inspectTaskPlan(input);
      expect(waiting.service.send).toBe(frozen.service.send);
      expect(waiting.notDo.technical.join('')).toContain('deepseek-open-platform · service-b-second');
      expect(waiting.notDo.technical.join('')).not.toContain('opencode-go ·');
      expect(db.prepare('SELECT component, canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? ORDER BY component').all(first.taskIntentId)).toEqual(original);
      cancelQueued(kind, target, launched);
    } finally { db.close(); }
  });
});
}
}
