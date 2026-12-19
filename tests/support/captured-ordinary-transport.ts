import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BaselineAnalysisExecutionOwner, type ExecutionOwnerDependencies, type ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import type { AnalysisRequestIdentity, LaunchBinding } from '../../src/service/analysis/baseline-analysis-store.js';
import { assuranceSamplingRequestDigest, parseAssuranceSamplingListedRefs, parseAssuranceSamplingMessageHeader } from '../../src/service/analysis/assurance-sampling-contract.js';
import { canonicalRecord, sha256Hex } from '../../src/service/analysis/canonical.js';
import { modelProfileFor } from '../../src/service/provider/model-profile.js';
import type { ModelServiceRouteId } from '../../src/shared/protocol/model-service.js';
import { clarificationMessageRequestDigest } from '../../src/service/provider/clarification-contract.js';
import { parseCrossUnitCitedBlocks } from '../../src/service/analysis/cross-unit-contract.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { OPENCODE_GO_SESSION_HEADER } from '../../src/service/provider/deepseek-adapter.js';
import { ownBlockIdsOf, substituteBlockPlaceholders, substituteCrossUnitBlockPlaceholders,
  substituteAssuranceSamplingBlockPlaceholders, substituteAssuranceSamplingRefPlaceholders } from '../../src/service/provider/local-deterministic-adapter.js';
import { resolveFixtureEntry, type ModelFixtureEntry, type ModelFixtureResponse } from '../../src/service/provider/model-fixture.js';
import type { EditorialStore } from '../../src/service/store.js';

/** `toolResults` are the local tool answers the request carried back, in order, as the model would read them. */
export type CapturedOrdinaryAnswer = (request: AnalysisRequestIdentity, message: string, toolResults?: readonly string[]) => ModelFixtureResponse | undefined;

/** A response schedule, not a policy fixture: entries carry no admitted fixture identity or digest on this route. */
export function capturedMapAnswer(entries: ReadonlyMap<string, ModelFixtureEntry>): CapturedOrdinaryAnswer {
  return (request, message) => {
    const ordinal = ['cross-unit-reduction', 'assurance-sampling', 'run-report-reflection'].includes(request.stage) ? 0 : request.unitOrdinal ?? 0;
    // Sampling's physical receipt names its complete message; its response schedule uses the frozen sampling header.
    // This is a closed stage translation for controlled ordinary response bytes, never a local fixture admission fallback.
    const sampling = request.stage === 'assurance-sampling' ? parseAssuranceSamplingMessageHeader(message) : null;
    const unitDigest = request.stage === 'units' ? clarificationMessageRequestDigest(message) : null;
    const digest = sampling === null ? unitDigest ?? request.requestDigest : request.requestDigest === canonicalRecord(message).digest
      ? assuranceSamplingRequestDigest(request.contractDigest, sampling.unitOrdinal, sampling.unitDigest, sampling.sampleDigest) : '';
    const entry = resolveFixtureEntry(entries, ordinal, digest, request.attemptIndex);
    if (entry?.capture !== undefined) throw new Error('CAPTURED_ORDINARY_RECORDED_REPLAY_FORBIDDEN');
    return entry?.response;
  };
}

/**
 * The existing ordinary-production L2 composition: actual accepted policy/connection, Store/Plan/DSH/Egress/Broker and
 * fixture:null, with a captured nativeFetch that never opens a socket or reads an enrolled/OS credential. Every response
 * must name the real persisted physical request admission, including stage and attempt. Unmatched requests fail closure.
 * Ordinary execution uses a technical Session per unit and can run three units concurrently under an unset ceiling;
 * callers that specifically need serial behavior must select a genuine finite Plan through the public editor API.
 */
export function capturedOrdinaryExecution(store: EditorialStore, codeRoot: string, dataRoot: string, requestGovernor: ModelRequestGovernor,
  answer: CapturedOrdinaryAnswer,
  controls: Pick<ExecutionOwnerDependencies, 'capacity' | 'unitHold' | 'stageHold' | 'materialGuard' | 'influenceGuard' | 'seriesScopeGuard'> & Partial<Pick<ExecutionOwnerDependencies, 'secretResolver'>> & { transportHold?: (request: AnalysisRequestIdentity, message: string, signal: AbortSignal) => Promise<void> } = {}, route: ModelServiceRouteId = 'opencode-go') {
  const { transportHold, ...executionControls } = controls;
  const abortedRequests: AnalysisRequestIdentity[] = [];
  const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((binding) => binding.route === route)!;
  let connection = store.getModelServiceRouteConnection(route);
  if (connection === null) connection = store.saveModelServiceConnection('Captured ordinary response schedule', null, 'needs-attention', route);
  store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', route);
  store.selectModelServiceRoute(route);
  const binding = { ...allowed, credentialReference: connection.credentialReference };
  const policy = resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', binding);
  strictEqual(policy.integrityState, 'verified'); strictEqual(policy.denialReason, null);
  const launch: LaunchBinding = { operationalScope: 'ordinary-production', policy,
    live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } };
  store.baselineAnalysisLedger.bindLaunch(launch);
  store.initialEvaluationLedger.bindLaunch(launch);
  store.factualReviewLedger.bindLaunch(launch);
  const unmatched: string[] = [];
  const requests: AnalysisRequestIdentity[] = [];
  const runRecordIds = new Map<string, string>();
  const wireRequests: Array<{ model: string; reasoning_effort?: string; max_tokens?: number; messages: Array<{ role: string; content: string }> }> = [];
  const nativeFetch: typeof fetch = async (url, init) => {
    const refuse = (reason = 'unmatched-request'): never => { unmatched.push(reason); throw new Error('CAPTURED_ORDINARY_UNMATCHED_REQUEST'); };
    if (String(url) !== allowed.endpoint || init === undefined) return refuse();
    const body = JSON.parse(String(init.body)) as { model: string; messages: Array<{ role: string; content: string }> };
    const message = body.messages.findLast((entry) => entry.role === 'user')?.content;
    if (typeof message !== 'string') return refuse();
    const sessionId = new Headers(init.headers).get(OPENCODE_GO_SESSION_HEADER);
    if (route === 'opencode-go' && sessionId === null) return refuse('session-header-missing');
    const db = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    let request: AnalysisRequestIdentity | undefined;
    let runRecordId: string | undefined;
    let frozenModel: string | undefined;
    try {
      const identityField = sessionId === null ? 'messageDigest' : 'sessionId';
      const row = db.prepare(`SELECT run_record_id, canonical_json FROM analysis_run_states
        WHERE json_extract(canonical_json, '$.requestAdmission.data.event.kind') = 'admit'
        AND json_extract(canonical_json, '$.requestAdmission.data.event.request.${identityField}') = ? ORDER BY rowid DESC LIMIT 1`).get(sessionId ?? sha256Hex(message));
      if (typeof row?.canonical_json === 'string') request = (JSON.parse(row.canonical_json) as {
        requestAdmission: { data: { event: { request: AnalysisRequestIdentity } } } }).requestAdmission.data.event.request;
      if (row !== undefined) {
        runRecordId = String(row.run_record_id);
        const plan = db.prepare(`SELECT p.canonical_json FROM analysis_run_records r
          JOIN analysis_run_authorizations a ON a.authorization_id = r.authorization_id
          JOIN analysis_plan_versions v ON v.task_intent_id = r.task_intent_id AND v.plan_envelope_sha256 = a.plan_envelope_sha256
          JOIN analysis_plan_records p ON p.task_intent_id = r.task_intent_id AND p.plan_version = v.ordinal
          WHERE r.run_record_id = ? AND p.component = 'provider-resolution-plan'`).get(row.run_record_id!);
        if (typeof plan?.canonical_json === 'string') frozenModel = JSON.parse(plan.canonical_json).executionRoute.model;
      }
    } finally { db.close(); }
    if (request === undefined || body.model !== frozenModel || typeof message !== 'string') return refuse();
    requests.push(request);
    runRecordIds.set(request.requestId, runRecordId!);
    wireRequests.push(body);
    if (transportHold !== undefined) {
      const signal = init.signal ?? new AbortController().signal;
      await new Promise<void>((done, fail) => {
        const abort = (): void => { abortedRequests.push(request!); fail(new DOMException('Captured request aborted', 'AbortError')); };
        if (signal.aborted) { abort(); return; }
        signal.addEventListener('abort', abort, { once: true });
        void transportHold(request!, message, signal).then(done, fail).finally(() => signal.removeEventListener('abort', abort));
      });
    }
    let response: ModelFixtureResponse | undefined;
    const toolResults = body.messages.filter((entry) => entry.role === 'tool').map((entry) => entry.content);
    try { response = answer(request, message, toolResults); } catch (error) { unmatched.push('invalid-response-schedule'); throw error; }
    if (response === undefined) return refuse(`${request.stage}:${request.unitOrdinal ?? 'none'}:response-missing`);
    // A fixture's status-less permanent adapter error becomes an actual non-retryable HTTP failure on this route.
    if (response.kind === 'adapter-failure') return new Response(JSON.stringify({ error: { message: response.message } }), { status: response.status ?? 400 });
    if (response.kind === 'quota-exceeded') return new Response(JSON.stringify({ error: { message: response.message } }), { status: response.status });
    // An accepted HTTP response cut off mid-JSON exercises the real adapter's AI7_OUTCOME_UNKNOWN classification.
    if (response.kind === 'outcome-unknown') return new Response('{"choices":[', { status: 200, headers: { 'content-type': 'application/json' } });
    if (response.kind === 'interrupted') throw new Error(response.kind);
    if (response.kind === 'tool-calls') return new Response(JSON.stringify({ model: body.model, choices: [{ finish_reason: 'tool_calls', message: { content: null,
      tool_calls: response.calls.map((call, index) => ({ id: `call_${toolResults.length}_${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } }],
      usage: { prompt_tokens: response.usage.inputTokens, completion_tokens: response.usage.outputTokens } }), { status: 200 });
    if (response.kind !== 'unit-result') return refuse();
    const text = substituteAssuranceSamplingBlockPlaceholders(substituteAssuranceSamplingRefPlaceholders(
      substituteCrossUnitBlockPlaceholders(substituteBlockPlaceholders(response.text, ownBlockIdsOf(message)), parseCrossUnitCitedBlocks(message)),
      parseAssuranceSamplingListedRefs(message)), message);
    if (modelProfileFor(allowed.route, body.model)?.capabilities.requestShape === 'anthropic-messages')
      return new Response(JSON.stringify({ model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn',
        usage: { input_tokens: response.usage.inputTokens, output_tokens: response.usage.outputTokens } }), { status: 200 });
    return new Response(JSON.stringify({ model: body.model,
      choices: [{ message: { content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: response.usage.inputTokens, completion_tokens: response.usage.outputTokens } }), { status: 200 });
  };
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy: policy,
    currentLaunchPolicy: () => policy, productionPolicyFor: (frozen) => resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', frozen),
    fixture: null, production: { scope: 'ordinary-production', nativeFetch },
    secretResolver: { resolve: async () => 'synthetic-captured-transport-placeholder' }, ...executionControls });
  return { owner, policy, launch, nativeFetch, requests, runRecordIds, wireRequests, abortedRequests, assertMatched: () => strictEqual(unmatched.length, 0,
    `CAPTURED_ORDINARY_UNMATCHED_REQUEST ${unmatched.join(', ')}`) };
}
