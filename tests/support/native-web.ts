import { NativeWebAuthority, evaluateEgress, type EgressAttemptScope, type EgressBindingFacts, type EgressDecision, type RemoteExecutionRoute, type TransmitTicket } from '../../src/service/provider/egress-gate.js';
import type { NativeWebRequest } from '../../src/service/provider/native-web.js';
import type { AssembledModelPayload } from '../../src/service/provider/payload.js';
import type { ModelUsage } from '../../src/service/provider/response-normalization.js';
import { chooseWebAccess, nativeWebOf, type WebAccessChoice } from '../../src/service/provider/web-access.js';
import type { AdmittedProviderRule } from '../../src/shared/protocol.js';

/** A synthetic policy rule, binding and authority for the provider's own web tools (ADR 0110, #1771). No shipped policy has the block. */
export const NATIVE_KIND = 'editorial-review/synthetic-research';
export const NATIVE_BINDING_DIGEST = 'a'.repeat(64);

export const nativeRule = (route: string, model: string, overrides: Record<string, unknown> = {}): AdmittedProviderRule => ({
  ruleId: 'synthetic-research-rule', taskKinds: [NATIVE_KIND, 'editorial-review/synthetic-local'], route, model,
  webSearchToolAllowed: true, platformTools: {}, nativeWeb: { taskKinds: [NATIVE_KIND], search: true, read: true, continuations: 2 }, ...overrides,
}) as unknown as AdmittedProviderRule;

export const nativeChoice = (route: RemoteExecutionRoute, model: string, permission = { search: true, read: true }): WebAccessChoice =>
  chooseWebAccess({ permission, native: nativeWebOf(route, model), settings: { connections: [], alwaysUseSelected: false } });

export const nativeBinding = (route: string, model: string, overrides: Partial<EgressBindingFacts> = {}): EgressBindingFacts => ({
  bindingDigest: NATIVE_BINDING_DIGEST, route, model, systemPrompt: '合成系统提示。', outboundDataCategory: 'public-or-synthetic',
  policy: { operationalScope: 'ordinary-production', providerProcessingVersion: 'v37', liveTransmissionAllowed: true, authorizedLiveTransmissionCount: 'bounded-by-run' },
  admittedUserMessages: new Set(), ...overrides,
}) as EgressBindingFacts;

export const nativeScope = (overrides: Partial<EgressAttemptScope> = {}): EgressAttemptScope => ({
  currentBindingDigest: () => NATIVE_BINDING_DIGEST, acceptedOutputDigests: new Set(), ceilingState: () => 'within', ...overrides,
});

export function openNative(route: RemoteExecutionRoute, model: string, options: { rule?: Record<string, unknown>; taskKind?: string; choice?: WebAccessChoice;
  binding?: EgressBindingFacts; scope?: EgressAttemptScope; onPausedUsage?: (usage: ModelUsage | null) => void } = {}): NativeWebAuthority {
  return NativeWebAuthority.open({ rule: nativeRule(route, model, options.rule), taskKind: options.taskKind ?? NATIVE_KIND,
    choice: options.choice ?? nativeChoice(route, model), onPausedUsage: options.onPausedUsage ?? (() => undefined) },
  options.binding ?? nativeBinding(route, model), options.scope ?? nativeScope());
}

/** The real gate's ticket for one request, or `null` with the decision left to the caller's expectation. */
export function nativeTicket(payload: AssembledModelPayload, authority: NativeWebAuthority | null, request: NativeWebRequest | null,
  facts: Partial<EgressBindingFacts> = {}, scope: EgressAttemptScope = nativeScope()): { decision: EgressDecision; ticket: TransmitTicket | null } {
  const decision = evaluateEgress(payload, nativeBinding(payload.provider, payload.model, facts), scope, authority === null || request === null ? null : { authority, request });
  return { decision, ticket: decision.decision === 'transmit-remote' ? decision.ticket : null };
}
