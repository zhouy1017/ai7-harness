import { randomUUID } from 'node:crypto';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import type { ModelRequestGovernor, ModelRequestProducer } from '../analysis/execution.js';
import type { AnalysisKindDefinition } from '../analysis/kind-definition.js';
import { liveKindAdmission, liveKindContractCategories } from '../analysis/live-kind-admission.js';
import { RequestReservations, requestTokenBound } from '../analysis/request-reservations.js';
import { describeComposition, prepareExecution, type PrimaryAgentHarnessHandle } from '../harness/primary-agent-harness.js';
import { resolveSourceCheckoutLaunchPolicySync, type ConfiguredProviderBinding, type OrdinaryProductionRuntime } from '../launch-policy.js';
import { AI7_FAILURE_CODES } from '../provider/classification.js';
import { CredentialBroker, type CredentialSlotBinding, type SecretResolver } from '../provider/credential-broker.js';
import { DeepSeekOpenAiCompatibleAdapter, PROVIDER_ROUTE_PROFILES, modelRequestNotSent } from '../provider/deepseek-adapter.js';
import { evaluateEgress, type EgressBindingFacts, type ExecutionRoute, type RemoteExecutionRoute, type TransmitTicket } from '../provider/egress-gate.js';
import type { LocalToolsRule } from '../provider/local-tools.js';
import { modelProfileFor } from '../provider/model-profile.js';
import { PlatformToolSession } from '../provider/platform-tool-session.js';
import type { RetrievalIndex } from '../retrieval/index.js';
import { StoreError } from '../store-records.js';
import { liveMaterialContract } from '../task-material-references.js';
import type { OrdinaryProductionProviderProcessingVersion } from '../../shared/protocol.js';

/** One reading: the frozen contract, its one message, the recipient the editor confirmed and everything that may stop it. */
export interface ComparisonRequest {
  readonly definition: AnalysisKindDefinition;
  readonly message: string;
  readonly binding: ConfiguredProviderBinding;
  readonly localTools: LocalToolsRule | null;
  readonly retrieval: () => RetrievalIndex;
  /** The most it may use in all; `null` when this model's answer has no bound, which the preview said as 未知. */
  readonly usageCeiling: number | null;
  /** Asked before every request, retained material and authority alike; `false` sends nothing more. */
  readonly current: () => boolean;
  /** Records the attempt. Called once, with nothing between it and the first request. */
  readonly beforeFirstSend: () => void;
  readonly signal?: AbortSignal | undefined;
}

export interface ComparisonAnswer {
  readonly kind: 'answered' | 'outcome-unknown' | 'failed';
  readonly text: string | null;
  readonly code: string | null;
  readonly requests: number;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
}
export type ComparisonSend = (request: ComparisonRequest) => Promise<ComparisonAnswer>;

const UNKNOWN: ReadonlySet<string> = new Set([AI7_FAILURE_CODES.OUTCOME_UNKNOWN, AI7_FAILURE_CODES.INTERRUPTED]);
const refused = (): StoreError => new StoreError('MODEL_COMPARISON_UNAVAILABLE', '所选模型、连接或参考依据已经变化，没有发送。请重新看一遍再开始。');

/**
 * Sends one 换模型试读 (#1937) under the existing review recipe: the launch policy resolved for the chosen binding, the review kind's
 * own admission, the one Egress Gate, the Credential Broker, the shared request governor and the rule's local tools. Nothing is
 * retried. A request that left and came back without a whole answer is an unknown outcome.
 */
export function modelComparisonSender(deps: { readonly codeRoot: string; readonly runtime: OrdinaryProductionRuntime; readonly secretResolver: SecretResolver;
  readonly requestGovernor: ModelRequestGovernor }): ComparisonSend {
  return async (request) => {
    const { definition, binding, message, localTools, signal } = request;
    const policy = resolveSourceCheckoutLaunchPolicySync(deps.codeRoot, 'ordinary-production', binding);
    const rule = liveKindAdmission(policy, definition, binding);
    const remote = binding.route as RemoteExecutionRoute, model = modelProfileFor(remote, binding.model), profile = PROVIDER_ROUTE_PROFILES[remote];
    const route = binding.route as ExecutionRoute;
    if (rule === null || rule.modelRole !== 'Main Editorial Role' || model === null || !request.current()) throw refused();
    const sessionId = randomUUID(), { promptContractDigest, systemPrompt } = definition;
    const compositionOptions = { version: 2 as const, ...(localTools === null ? {} : { localTools }) };
    const effort = binding.reasoningEffort === undefined ? {} : { reasoningEffort: binding.reasoningEffort };
    const composition = describeComposition(route, binding.model, promptContractDigest, compositionOptions);
    const bindingDigest = sha256Hex(canonicalJson({ kind: 'model-comparison', sessionId, composition: composition.digest, binding }));
    const broker = new CredentialBroker(deps.secretResolver, { developmentReferences: 'refused' });
    const slot: CredentialSlotBinding = { bindingDigest, modelRole: 'Main Editorial Role', slot: binding.credentialSlot as CredentialSlotBinding['slot'],
      credentialReference: binding.credentialReference, isCurrent: request.current };
    const material = liveMaterialContract(definition.clarificationBase ?? definition);
    const facts: EgressBindingFacts = { ...effort, bindingDigest, route, model: binding.model, systemPrompt, outboundDataCategory: 'unpublished-excerpts',
      ruleOutboundCategories: new Set(rule.outboundDataCategories), contractCategories: new Set(liveKindContractCategories(definition.kind, definition)),
      ...(material === null ? {} : { materialExcerpts: material.materials, frozenMaterialDigests: new Set(material.sources.map((source) => source.sha256)) }),
      policy: { operationalScope: 'ordinary-production', providerProcessingVersion: policy.providerProcessing.version as OrdinaryProductionProviderProcessingVersion,
        liveTransmissionAllowed: true, authorizedLiveTransmissionCount: 'bounded-by-run' },
      admittedUserMessages: new Set([message]), ...(localTools === null ? {} : { localTools }) };
    let current: string | null = null, ticket: TransmitTicket | null = null, requests = 0, recorded = false, notRecorded: unknown = null;
    let adapter: DeepSeekOpenAiCompatibleAdapter | null = null;
    const usage = { inputTokens: 0, outputTokens: 0 }, counted = new Set<object>(), reservations = new RequestReservations();
    const count = (): void => {
      const last = adapter?.lastCanonicalResult;
      if (last == null || counted.has(last) || !('usage' in last) || last.usage == null) return;
      counted.add(last); usage.inputTokens += last.usage.inputTokens; usage.outputTokens += last.usage.outputTokens;
    };
    const scope = { currentBindingDigest: () => request.current() ? current : null, acceptedOutputDigests: new Set<string>(),
      ceilingState: () => request.usageCeiling === null ? 'not-applicable' as const : reservations.exhausted ? 'reached' as const : 'within' as const };
    const retrieval = localTools === null ? null : request.retrieval();
    const tools = retrieval === null ? null : new PlatformToolSession({ binding: facts, scope, retrieval, purpose: 'model-comparison' });
    const requireRunning = (turn?: AbortSignal | null): void => {
      if (signal?.aborted === true || turn?.aborted === true || !request.current()) throw Object.assign(refused(), { requestSent: false });
    };
    const producer: ModelRequestProducer = deps.requestGovernor.registerProducer({ key: `model-comparison:${sessionId}`, kind: 'fast-role', lane: 'foreground' });
    try {
      const harness: PrimaryAgentHarnessHandle = await prepareExecution({
        ...effort, sessionId, route, model: binding.model, systemPrompt, promptContractDigest, compositionOptions,
        ...(localTools === null || tools === null ? {} : { localToolsRule: localTools, localTools: tools }),
        acquireRequest: async (_payload, turn) => {
          const permit = await deps.requestGovernor.acquire(producer, signal === undefined ? turn : AbortSignal.any([signal, turn]));
          return { release: () => { ticket = null; permit.release(); } };
        },
        adapterFactory: (codes) => adapter = new DeepSeekOpenAiCompatibleAdapter({
          ...effort, broker, slotBinding: slot, tickets: { take: () => { const taken = ticket; ticket = null; return taken; } }, attribution: () => ({}),
          promptContractDigest, codes, profile, modelProfile: model, ...(signal === undefined ? {} : { signal }), beforeSend: () => requireRunning(),
          ...(policy.providerProcessing.transport === undefined ? {} : { transportSettings: policy.providerProcessing.transport }),
          sessionId: () => harness.currentSessionId(),
          transport: (url, init) => {
            // The attempt is on record before anything leaves; a record that cannot be written is an observed no-send.
            try {
              requireRunning(init.signal);
              if (!recorded) { request.beforeFirstSend(); recorded = true; }
            } catch (error) { notRecorded = error; throw modelRequestNotSent(init, error); }
            requests += 1;
            return deps.runtime.nativeFetch(url, init);
          },
        }),
        gate: (payload) => {
          count();
          reservations.settle();
          if (request.usageCeiling !== null && profile.maxOutputTokens !== null) reservations.reserve(
            requestTokenBound({ system: payload.system ?? '', tools: payload.tools ?? [], messages: payload.messages }, profile.maxOutputTokens),
            [{ limit: request.usageCeiling, settled: usage.inputTokens + usage.outputTokens }]);
          return evaluateEgress(payload, facts, tools?.egressScope ?? scope);
        },
        onTransmitTicket: (issued) => { ticket = issued; },
      });
      let failure: string | null = null, text: string | null = null, ambiguous = false;
      try {
        if (await broker.checkReadiness(slot) !== 'present') throw new StoreError('MODEL_CONNECTION_CREDENTIAL_MISSING', '这个模型连接没有可用的密钥，没有发送。请在「设置 › 模型服务」重新输入。');
        harness.bindExecution({ harnessSessionId: sessionId, behaviorCompositionDigest: harness.composition.digest, promptContractDigest });
        current = bindingDigest;
        const outcome = await harness.submitUnit(message);
        count();
        const last = outcome.signals.at(-1);
        const candidate = outcome.signals.findLast((entry) => entry.kind === 'contentCandidate');
        if (outcome.terminal === 'completed' && candidate?.kind === 'contentCandidate') text = candidate.text;
        else {
          failure = last !== undefined && 'failure' in last ? last.failure?.code ?? AI7_FAILURE_CODES.OUTCOME_UNKNOWN : 'MODEL_COMPARISON_ANSWER_EMPTY';
          ambiguous = outcome.terminal === 'ambiguous' || UNKNOWN.has(failure);
        }
      } finally { current = null; await harness.finish(); }
      const spent = counted.size === 0 ? null : { ...usage };
      if (text !== null) return { kind: 'answered', text, code: null, requests, usage: spent };
      // Nothing left the computer: the refusal is said, and there is no attempt to keep.
      if (requests === 0) throw notRecorded instanceof StoreError ? notRecorded : refused();
      return { kind: ambiguous ? 'outcome-unknown' : 'failed', text: null, code: failure, requests, usage: spent };
    } finally { deps.requestGovernor.unregisterProducer(producer); retrieval?.dispose(); }
  };
}
