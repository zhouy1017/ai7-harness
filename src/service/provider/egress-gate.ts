import { sentReasoningEffort } from '../../shared/runtime-execution-config.js';
import { SEARCH_BACKENDS } from './search-backends.js';
import { LOCAL_TOOL_RESULT_MAX_BYTES, type LocalToolsRule } from './local-tools.js';
import { randomUUID } from 'node:crypto';
import type { AdmittedProviderRule, OrdinaryProductionProviderProcessingVersion, OrdinaryProductionRouteId, SearchConnectionTestPolicy } from '../../shared/protocol.js';
import type { ConfiguredCredentialSlot, ConfiguredRouteId } from '../../shared/provider-configuration.generated.js';
import { CONFIGURED_RUNTIME_MODEL_TABLE } from '../../shared/provider-configuration.generated.js';
import type { OutboundDataCategoryId } from '../../shared/protocol.js';
import { DIGEST_PATTERN, canonicalJson, sha256Hex, isRecord } from '../analysis/canonical.js';
import { assistantToolCalls, messageText, toolResultOf, seriesScopeRefusal, type AssembledContentBlock, type AssembledMessage, type AssembledModelPayload } from './payload.js';
import type { QualifiedGlobalAttemptMetadata } from '../dialogue/dialogue-ledger.js';
import { nativeWebCombines, nativeWebDigest, type NativeWebRequest } from './native-web.js';
import { admittedNativeWeb } from './native-web-rule.js';
import type { ModelUsage } from './response-normalization.js';
import type { WebAccessChoice } from './web-access.js';
import {
  PLATFORM_TOOL_NAMES,
  ruleNamedToolSchemas,
  canonicalPublicUrl,
  toolArgumentsDigest,
  toolSetEqualsPlatformSchemas,
  type PlatformToolArguments,
  type PlatformToolName,
  type ToolSchemaVersion,
  type PlatformToolsRule as LegacyPlatformToolsRule,
} from './platform-tools.js';

/**
 * The AI7-owned final Provider Payload/Egress Gate. Immediately before every model transmission it
 * receives the complete serialized model-bound payload after DSH context assembly and compares every
 * datum with the immutable Execution Binding, the Run Source Scope (the exact unit prompts derived
 * from the bound Coverage Manifest), the Provider Resolution Plan (route and model), the Outbound Data
 * Category, and the trusted scope's Provider Processing policy pin. It returns exactly one decision:
 * `transmit-local` (the deterministic route, no egress), `transmit-remote` (never under v1), or
 * `refuse` with a safe AI7 reason. A refusal sends nothing.
 */
export const LOCAL_DETERMINISTIC_ROUTE = 'ai7-local-deterministic' as const;
export const LOCAL_DETERMINISTIC_MODEL = 'ai7-deterministic-fixture' as const;
/*
 * Retained adapter aliases and the developer-live binding come from reviewed configuration (ADR 0095 §6).
 * The latter must still match the selected developer-live policy exactly. The gate below checks every
 * request against its frozen binding and policy; a configuration row alone never permits a send.
 */
export const DEEPSEEK_ROUTE = CONFIGURED_RUNTIME_MODEL_TABLE.legacyDeepSeek.route satisfies ConfiguredRouteId;
export const DEEPSEEK_MODEL = CONFIGURED_RUNTIME_MODEL_TABLE.legacyDeepSeek.model;
/** The developer-live route of Provider Processing v9 (ADR 0065, ADR 0067): OpenCode Go with the bare model id. */
export const OPENCODE_GO_ROUTE = CONFIGURED_RUNTIME_MODEL_TABLE.developerLive.route satisfies ConfiguredRouteId;
export const OPENCODE_GO_MODEL = CONFIGURED_RUNTIME_MODEL_TABLE.developerLive.model;

/**
 * Every route a Provider Resolution Plan may bind: the local adapter, and the routes the reviewed runtime model table records —
 * the developer-live binding and each production role's choices (Issues #811, #1225). Not every route a provider document
 * declares: a declared format is a claim about the request shape, and a route becomes bindable only when a Provider Processing
 * revision names its exact binding (ADR 0073 §3, ADR 0095 §6). This union is a narrower statement than `RemoteExecutionRoute`.
 */
export type ExecutionRoute = typeof LOCAL_DETERMINISTIC_ROUTE | typeof DEEPSEEK_ROUTE | typeof OPENCODE_GO_ROUTE | OrdinaryProductionRouteId;
/**
 * Every remote route a profile may be declared for, bindable or not; all of them are served by the same adapter. The
 * members are the routes the provider documents under `config/providers/` declare (ADR 0073 §2): a closed union,
 * extended by generation from reviewed documents and never by hand.
 */
export type RemoteExecutionRoute = ConfiguredRouteId;
/** The logical credential slots of the Main Editorial Role: one per configured provider (ADR 0073 §4), from the same documents. */
export type CredentialSlot = ConfiguredCredentialSlot;

/**
 * The trusted scope's Provider Processing pin: selected v22 admits baseline analysis, enrolled background analysis within a
 * mandatory ceiling, editorial dialogue, review (with cross-deliverable consistency), writing, evaluation, and 润色 and
 * conflict-regeneration Suggestions on V4.1, with the platform tools on review, writing and evaluation and the local
 * retrieval tool on every rule but background analysis, material translation and custom analysis. Historical v5, v9, v10, v11, v12, v14 and v16 and the superseded web
 * reservation v8 are readable identities, not launch selections.
 */
export type EgressPolicyPin =
  | {
      readonly operationalScope: 'development-ci';
      readonly providerProcessingVersion: 'v1' | 'v29';
      readonly liveTransmissionAllowed: false;
      readonly authorizedLiveTransmissionCount: 0;
    }
  | {
      readonly operationalScope: 'developer-live';
      readonly providerProcessingVersion: 'v5' | 'v8' | 'v9' | 'v10' | 'v11' | 'v12' | 'v14' | 'v16' | 'v18' | 'v20' | 'v22' | 'v24';
      readonly liveTransmissionAllowed: true;
      readonly authorizedLiveTransmissionCount: 'bounded-by-run';
    }
  // The editor's own model service under ordinary-production (Issue #811): the configured route, the Run's own ceiling.
  | {
      readonly operationalScope: 'ordinary-production';
      readonly providerProcessingVersion: OrdinaryProductionProviderProcessingVersion;
      readonly liveTransmissionAllowed: true;
      readonly authorizedLiveTransmissionCount: 'bounded-by-run';
    };

/**
 * The Run Budget Ceiling as the gate must see it immediately before a transmission: `unset` is a
 * refusal under v9, because Provider Processing v9 requires a non-`unset` ceiling, and `reached`
 * refuses because the Run has spent its bound. `not-applicable` is an Interactive Editorial Dialogue's
 * (ADR 0088 §4): a dialogue has no Run, so no per-Run ceiling applies and its single bounded payload is
 * its bound. It is admitted only for a binding whose rule names the editor's selected excerpt; for any
 * other binding it refuses as `unset` does.
 */
export type EgressCeilingState = 'unset' | 'within' | 'reached' | 'not-applicable';

/**
 * What a Run may send. Analysis sends the admitted public or synthetic material it was planned over; an Interactive Editorial
 * Dialogue (Issue #52, S17a) sends the words the editor selected in their own manuscript, and its question. A dialogue's
 * excerpt reaches the local deterministic route, or a remote one only under an allow rule that names it (S17c). 润色这段 sends
 * the editor's selected words too, and 基于当前稿件重新生成建议 the three texts of one conflict unit of the editor's own
 * manuscript (Issue #842), each under the same reading as the dialogue's excerpt. The other three identifiers Provider
 * Processing v11 names (Issue #841) never stand as a binding's own category: a contract that
 * carries one beside the SampleBook names it in `contractCategories`, sent remotely only under a rule naming each (#429).
 */
export type OutboundDataCategory = OutboundDataCategoryId;

/** The categories that carry the editor's own manuscript words: never public, so a remote route needs a rule naming each. */

/** The binding facts the gate compares against; a frozen subset of the persisted Execution Binding. */
export type RuntimePlatformToolsRule = Omit<LegacyPlatformToolsRule, 'websearch'> & {
  readonly websearch: LegacyPlatformToolsRule['websearch'] | {
    readonly selection: 'user-configured';
    readonly backends: ReadonlyArray<{ readonly id: string; readonly host: string; readonly credentialSlot: string }>;
  };
};
type PlatformToolsRule = RuntimePlatformToolsRule;

function legacySearchHost(rule: PlatformToolsRule): string {
  return 'host' in rule.websearch ? rule.websearch.host : '';
}

export interface SearchBackendBinding {
  readonly backendId: string;
  readonly host: string;
  readonly endpoint: string;
  readonly credentialSlot: CredentialSlot;
  readonly credentialReference: string;
}

export interface EgressBindingFacts {
  readonly reasoningEffort?: string | null;
  readonly factualClaimScope?: { readonly stage: 'claim-extraction' | 'web-verification'; readonly current: () => boolean };
  /** Exact user packet built by a bounded Flash contract or its Pro learning continuation. */
  readonly structuredTaskMessageDigest?: string;
  readonly learningCurationScope?: { readonly messageDigest: string; readonly current: () => boolean };
  /** Book-less dialogue's exact listed revisions, disclosure and retained redaction, rechecked at the final gate. */
  readonly globalAgentScope?: {
    readonly qualification?: QualifiedGlobalAttemptMetadata;
    readonly payloadCurrent: () => boolean;
  } & ({ readonly rule: NonNullable<AdmittedProviderRule['globalAgentDialogue']>; readonly scopedRule?: undefined } |
    /** v31's scoped tool rule (#1171): its four declared local tools are the only tool set it admits. */
    { readonly rule?: undefined; readonly scopedRule: NonNullable<AdmittedProviderRule['globalAgentScopedDialogue']> });
  readonly seriesScopeGuard?: () => string | null;
  readonly searchBackend?: SearchBackendBinding;
  /** The Plan's frozen 备用来源 (Issue #1226), present only when one was frozen: its exact host's results are admitted too. */
  readonly searchFallback?: SearchBackendBinding;
  readonly bindingDigest: string;
  readonly route: ExecutionRoute;
  readonly model: string;
  readonly systemPrompt: string;
  readonly outboundDataCategory: OutboundDataCategory;
  readonly policy: EgressPolicyPin;
  /** Every admitted user-role message text, exactly as the Run Source Scope permits it to be sent. */
  readonly admittedUserMessages: ReadonlySet<string>;
  /**
   * The outbound categories the binding's Provider Processing allow rule names (Issue #52, S17c), read from the selected
   * policy's rule; absent for every binding whose rule names only public or synthetic material — baseline analysis and
   * review — which then reads exactly as before. The editor's selected excerpt reaches a remote route only when this set
   * holds it.
   */
  readonly ruleOutboundCategories?: ReadonlySet<OutboundDataCategory>;
  /**
   * The further categories the frozen prompt contract carries besides the binding's own (Issue #429): an evaluation
   * contract's editor-authored record or house 审稿意见 exemplars beside the public SampleBook. On a remote route the rule must
   * name each; the local deterministic route sends nothing out. Their bound is the Run's, never `not-applicable`. Absent for
   * every other binding, which then reads exactly as before.
   */
  readonly contractCategories?: ReadonlySet<OutboundDataCategory>;
  /** Bounded material words assembled by the wrapper, checked against the Task's exact frozen pins. */
  readonly materialExcerpts?: ReadonlyArray<{ readonly title: string; readonly paragraphs: ReadonlyArray<string> }>;
  readonly frozenMaterialDigests?: ReadonlySet<string>;
  /**
   * The platform tools the binding's Provider Processing rule names (ADR 0080 §7.5), read from the rule by
   * `readPlatformToolsRule`; absent or `null` when the rule names none — as Provider Processing v9's one rule names none —
   * and then every tool, tool call, tool result, search call, and fetch is refused exactly as before.
   */
  readonly platformTools?: PlatformToolsRule | null;
  /**
   * The web functions the frozen choice still offers when the model searches or reads by itself (`webFunctionsOf`, ADR 0110
   * §2); absent on every earlier plan, which offers both. It narrows `platformTools` and admits nothing without them.
   */
  readonly webFunctions?: ReadonlyArray<(typeof PLATFORM_TOOL_NAMES)[number]>;
  readonly localTools?: LocalToolsRule | null;
  readonly toolSchemaVersion?: ToolSchemaVersion;
}

/**
 * One tool result AI7 itself produced for this attempt, by tool-call id (ADR 0080 §7.2): the URL its bytes came from — the
 * search service's endpoint or the fetched page — and their SHA-256 and UTF-8 byte count. `sourceUrl` is `null` only for a
 * refusal AI7 composed itself (a duplicate call, a refused ticket), which carries no external bytes. The bytes themselves
 * live in the Research Snapshot Cache and are never logged.
 */
export interface AdmittedToolResult {
  readonly sourceKind?: 'tool';
  readonly backendId?: string;
  readonly host?: string;
  readonly capturedAt?: string;
  readonly callId: string;
  readonly tool: PlatformToolName;
  readonly sourceUrl: string | null;
  readonly sha256: string;
  readonly byteCount: number;
}

/** Mutable per-attempt scope state the execution owner maintains between steps. */
export interface EgressAttemptScope {
  /** The binding digest currently bound for this attempt, or `null` once finished or superseded. */
  currentBindingDigest: () => string | null;
  /** SHA-256 digests of assistant texts this attempt already accepted; prior history may carry only these. */
  readonly acceptedOutputDigests: ReadonlySet<string>;
  /** The ceiling state from accumulated usage, evaluated at this instant; `unset` on the deterministic route. */
  ceilingState?: () => EgressCeilingState;
  /** Digests (`assistantToolCallDigest`) of the tool-call messages this attempt's adapter returned (Issue #473). */
  readonly acceptedToolCallDigests?: ReadonlySet<string>;
  /** The tool results AI7 produced for this attempt, by `toolResultKey(callId, tool)` (Issue #473). */
  readonly admittedToolResults?: ReadonlyMap<string, AdmittedToolResult>;
  /** The unit's circuit breaker (ADR 0080 §7.4); intact when absent. */
  breakerState?: () => 'intact' | 'tripped';
  localBreakerState?: () => 'intact' | 'tripped';
  /** Whether a canonical URL is one the model cited or the search returned in this attempt (ADR 0079 §4.3). */
  citationAdmits?: (url: string) => boolean;
}

export type EgressRefusalReason =
  | 'series-retrieval-scope-changed'
  | 'binding-stale'
  | 'route-mismatch'
  | 'model-mismatch'
  | 'tools-present'
  | 'system-prompt-mismatch'
  | 'payload-out-of-scope'
  | 'unknown-message-role'
  | 'outbound-category-mismatch'
  | 'remote-route-denied-under-v1'
  | 'run-budget-ceiling-unset'
  | 'run-budget-ceiling-reached'
  | 'platform-tools-not-named'
  | 'ticket-book-foreign'
  | 'circuit-breaker-tripped'
  | 'fetch-target-invalid'
  | 'fetch-target-not-cited'
  | 'native-web-not-admitted'
  | 'native-web-continuation-invalid'
  | 'native-web-continuation-limit';

export interface TransmitTicket {
  readonly decision: 'transmit-remote';
  readonly bindingDigest: string;
  readonly payloadDigest: string;
  /**
   * The provider's own web tools this ticket admits (`nativeWebDigest`, ADR 0110), absent for a request without any. The digest
   * alone admits nothing: a native request is sent only after `redeemNativeWebTicket` finds the ticket the gate issued.
   */
  readonly nativeWebDigest?: string;
}

/**
 * One `call-search-service` decision (ADR 0080 §7.2): the search service host the rule names and the canonical-argument
 * digest of the one query it may carry. Single-use: `EgressTicketBook.redeem` admits it once.
 */
export interface SearchServiceTicket {
  readonly backend?: SearchBackendBinding;
  readonly decision: 'call-search-service';
  readonly ticketId: string;
  readonly bindingDigest: string;
  readonly host: string;
  readonly argumentsDigest: string;
}

/**
 * One `fetch-public-source` decision (ADR 0074 §3, ADR 0080 §7.2): one cited public URL, its host, and the canonical-argument
 * digest. Single-use, and the only way per-ticket host admission ever opens a host.
 */
export interface PublicSourceTicket {
  readonly decision: 'fetch-public-source';
  readonly ticketId: string;
  readonly bindingDigest: string;
  readonly url: string;
  readonly host: string;
  readonly argumentsDigest: string;
}

export type PlatformToolTicket = SearchServiceTicket | PublicSourceTicket;

export interface PlatformToolRefusal {
  readonly decision: 'refuse';
  readonly reason: EgressRefusalReason;
  readonly detail: string;
}
/**
 * The one `call-search-candidate-probe` decision (Issue #1055; the selected policy's `searchConnectionTest`): every pin the
 * policy freezes before secret access — the candidate, its endpoint, method, protocol and configuration digest, the fixed
 * arguments and request digest, the opaque credential reference, the selected policy and the explicit action — in one
 * single-use ticket. It opens no ticket book, names no research rule and is never a `call-search-service` ticket.
 */
export interface SearchCandidateProbeTicket {
  readonly decision: 'call-search-candidate-probe';
  readonly ticketId: string;
  readonly bindingDigest: string;
  readonly actionId: string;
  readonly backendId: string;
  readonly candidateId: string;
  readonly endpoint: string;
  readonly host: string;
  readonly method: 'POST';
  readonly protocol: SearchConnectionTestPolicy['protocol'];
  readonly configurationDigest: string;
  readonly arguments: SearchConnectionTestPolicy['arguments'];
  readonly argumentsDigest: string;
  readonly model?: string;
  readonly credentialSlot: CredentialSlot;
  readonly credentialReference: string;
  readonly policy: { readonly operationalScope: 'ordinary-production'; readonly providerProcessingVersion: string };
}
export type SearchCandidateProbeDecision = { readonly decision: 'call-search-candidate-probe'; readonly ticket: SearchCandidateProbeTicket } |
  { readonly decision: 'refuse'; readonly code: string; readonly detail: string };

const outstandingCandidateProbes = new Set<SearchCandidateProbeTicket>();
const candidateProbeReleases = new WeakSet<SearchCandidateProbeTicket>();

/**
 * Decide one explicit candidate connection test. Scope comes first: development-ci, fixture-recording and developer-live are
 * refused here, before a ticket, a credential or a transport exists. Then the selected policy's block must name exactly this
 * candidate's configured interface and arguments, and the connection must be the backend's own ready production reference.
 */
export function evaluateSearchCandidateProbe(input: {
  readonly operationalScope: string | null;
  readonly providerProcessingVersion: string | null;
  readonly policy: SearchConnectionTestPolicy | undefined;
  readonly candidate: { readonly backendId: string; readonly candidateId: string; readonly endpoint: string; readonly host: string; readonly method: 'POST';
    readonly protocol: SearchConnectionTestPolicy['protocol']; readonly headerForm: SearchConnectionTestPolicy['headerForm']; readonly credentialSlot: string; readonly arguments: SearchConnectionTestPolicy['arguments'] };
  readonly configurationDigest: string;
  readonly model?: string;
  /** Read only after the scope and policy checks pass. */
  readonly connection: () => { readonly credentialReference: string | null; readonly credentialOperationState: string } | undefined;
  readonly developmentReference: (reference: string) => boolean;
}): SearchCandidateProbeDecision {
  const refuse = (code: string, detail: string): SearchCandidateProbeDecision => ({ decision: 'refuse', code, detail });
  const { policy, candidate } = input;
  if (input.operationalScope !== 'ordinary-production' || policy === undefined || policy.rejectedOperationalScopes.some((scope) => scope === input.operationalScope)) {
    return refuse('SEARCH_CANDIDATE_PROBE_SCOPE_REFUSED', `连接测试只在本机正式使用下发送；当前环境（${input.operationalScope ?? '未知'}）不读取凭据，也不发送任何内容。`);
  }
  if (policy.backendId !== candidate.backendId || policy.candidateId !== candidate.candidateId || policy.endpoint !== candidate.endpoint ||
      policy.method !== candidate.method || policy.protocol !== candidate.protocol || policy.headerForm !== candidate.headerForm ||
      (policy.credentialSlot !== candidate.credentialSlot && policy.credentialFallbackSlot !== candidate.credentialSlot) ||
      canonicalJson(policy.arguments) !== canonicalJson(candidate.arguments) ||
      sha256Hex(canonicalJson(candidate.arguments)) !== policy.argumentsCanonicalSha256 || new URL(candidate.endpoint).hostname !== candidate.host) {
    return refuse('SEARCH_CANDIDATE_PROBE_POLICY_MISMATCH', '所选策略未准许这一候选接口或其固定查询；未读取凭据，也未发送任何内容。');
  }
  if (candidate.protocol !== 'deepseek-direct-search' && !input.model?.trim()) return refuse('SEARCH_CREDENTIAL_MISSING', '连接测试需要已保存的对应模型渠道与模型选择；未发送任何内容。');
  const connection = input.connection();
  const reference = connection?.credentialOperationState === 'ready' ? connection.credentialReference : null;
  if (reference === null || !DIGEST_PATTERN.test(input.configurationDigest) || input.developmentReference(reference)) {
    return refuse('SEARCH_CREDENTIAL_MISSING', '连接测试需要已保存的对应渠道凭据；请先在设置中保存。');
  }
  const pins = { actionId: randomUUID(), backendId: candidate.backendId, candidateId: candidate.candidateId, endpoint: candidate.endpoint, host: candidate.host,
    method: candidate.method, protocol: candidate.protocol, configurationDigest: input.configurationDigest, arguments: candidate.arguments,
    argumentsDigest: policy.argumentsCanonicalSha256, ...(input.model === undefined ? {} : { model: input.model }), credentialSlot: candidate.credentialSlot as CredentialSlot, credentialReference: reference,
    policy: { operationalScope: 'ordinary-production' as const, providerProcessingVersion: input.providerProcessingVersion ?? '' } };
  const ticket: SearchCandidateProbeTicket = Object.freeze({ decision: 'call-search-candidate-probe' as const, ticketId: randomUUID(), bindingDigest: sha256Hex(canonicalJson(pins)), ...pins });
  outstandingCandidateProbes.add(ticket);
  return { decision: 'call-search-candidate-probe', ticket };
}

/** Redeem a candidate probe ticket exactly once; the redemption is the one broker release it authorizes. */
export function redeemSearchCandidateProbe(ticket: SearchCandidateProbeTicket): boolean {
  if (!outstandingCandidateProbes.delete(ticket)) return false;
  candidateProbeReleases.add(ticket);
  return true;
}

/** Withdraw an unredeemed or unreleased candidate probe ticket: every exit releases what the decision held. */
export function releaseSearchCandidateProbe(ticket: SearchCandidateProbeTicket): void {
  outstandingCandidateProbes.delete(ticket);
  candidateProbeReleases.delete(ticket);
}

/** A redeemed candidate probe ticket authorizes one broker release of its own slot and reference, never another. */
export function consumeSearchCandidateProbeRelease(ticket: SearchCandidateProbeTicket): boolean {
  return candidateProbeReleases.delete(ticket);
}

export type SearchServiceDecision = { readonly decision: 'call-search-service'; readonly ticket: SearchServiceTicket } | PlatformToolRefusal;
export type PublicSourceDecision = { readonly decision: 'fetch-public-source'; readonly ticket: PublicSourceTicket } | PlatformToolRefusal;
export type PlatformToolEgressDecision = SearchServiceDecision | PublicSourceDecision;

/** What the gate keeps for one ticket book: the binding it was opened for, that binding's rule, and its unredeemed tickets. */
interface TicketBookState {
  readonly bindingDigest: string;
  readonly rule: PlatformToolsRule;
  readonly backend?: SearchBackendBinding;
  readonly currentBindingDigest: () => string | null;
  /** Each unredeemed ticket by id, as the exact frozen object the gate issued. */
  readonly outstanding: Map<string, PlatformToolTicket>;
}

/** Every book the gate opened (#676): a book is the gate's only when it is here, and the state lives nowhere else. */
const ticketBooks = new WeakMap<EgressTicketBook, TicketBookState>();
/** The key only `EgressTicketBook.open` holds: a book constructed any other way throws before it holds anything. */
const TICKET_BOOK_KEY: unique symbol = Symbol('egress-ticket-book');

/**
 * The single-use tickets of one attempt's platform-tool decisions (ADR 0080 §7.2; #676). Only the gate opens a book — for
 * one binding whose rule names the platform tools — and only the gate's two decision functions issue into it: the book has
 * no method that issues, and its state is held by this module, not by the object. A forwarder redeems through
 * `redeemEgressTicket` the exact ticket it was handed before it sends a byte; a ticket redeems once, only from the book
 * that issued it, and only while the binding it was issued for is still the attempt's current binding.
 */
export class EgressTicketBook {
  private constructor(key: typeof TICKET_BOOK_KEY, state: TicketBookState) {
    if (key !== TICKET_BOOK_KEY) throw new Error('EGRESS_TICKET_BOOK_NOT_OPENED_BY_GATE');
    ticketBooks.set(this, state);
  }

  /**
   * Open the ticket book of one attempt: for this binding, whose rule must name the platform tools under developer-live, and
   * this scope, whose current binding every redemption re-reads. Under Provider Processing v9 no rule names them, so no
   * book can be opened at all.
   */
  static open(binding: EgressBindingFacts, scope: Pick<EgressAttemptScope, 'currentBindingDigest'>): EgressTicketBook {
    const rule = platformToolsOf(binding);
    if (rule === null || !DIGEST_PATTERN.test(binding.bindingDigest)) throw new Error('PLATFORM_TOOLS_NOT_NAMED');
    return new EgressTicketBook(TICKET_BOOK_KEY, {
      bindingDigest: binding.bindingDigest,
      rule,
      ...(binding.searchBackend === undefined ? {} : { backend: binding.searchBackend }),
      currentBindingDigest: scope.currentBindingDigest,
      outstanding: new Map(),
    });
  }

  /** Withdraw an issued ticket unredeemed — the call was answered from the Research Snapshot Cache and sends nothing. */
  revoke(ticket: PlatformToolTicket): void {
    const state = ticketBooks.get(this);
    if (state !== undefined && state.outstanding.get(ticket.ticketId) === ticket) state.outstanding.delete(ticket.ticketId);
  }

  /** How many issued tickets have not been redeemed. */
  get outstanding(): number {
    return ticketBooks.get(this)?.outstanding.size ?? 0;
  }
}

/** Issue one ticket into a book the gate opened. Module-private: the two decision functions are its only callers. */
function issueTicket<T extends PlatformToolTicket>(state: TicketBookState, body: Omit<T, 'ticketId'>): T {
  const ticket = Object.freeze({ ...body, ticketId: randomUUID() }) as T;
  state.outstanding.set(ticket.ticketId, ticket);
  return ticket;
}

/**
 * Redeem one ticket exactly once (#676), and return the rule of the binding it was issued under — the only rule a forwarder
 * may build its request from. `null` — and nothing may be sent — for a book the gate did not open, a ticket this book did
 * not issue (a copy of an issued ticket included), one already redeemed or revoked, or one whose binding is no longer the
 * attempt's current binding; a ticket refused for a stale binding is spent and never redeems later.
 */
export function redeemEgressTicket(book: EgressTicketBook, ticket: PlatformToolTicket): PlatformToolsRule | null {
  const state = ticketBooks.get(book);
  if (state === undefined) return null;
  if (state.outstanding.get(ticket.ticketId) !== ticket) return null;
  state.outstanding.delete(ticket.ticketId);
  if (ticket.bindingDigest !== state.bindingDigest || state.currentBindingDigest() !== state.bindingDigest) return null;
  if (ticket.decision === 'call-search-service' && ticket.backend !== undefined) searchCredentialReleases.add(ticket);
  return state.rule;
}

const searchCredentialReleases = new WeakSet<SearchServiceTicket>();
/** A redeemed genuine search ticket authorizes one broker release, never a transmit-remote release. */
export function consumeSearchCredentialRelease(ticket: SearchServiceTicket): boolean {
  return searchCredentialReleases.delete(ticket);
}

function searchBackendAdmitted(binding: EgressBindingFacts, rule: PlatformToolsRule): boolean {
  const backend = binding.searchBackend;
  if (backend === undefined) return !('backends' in rule.websearch);
  const declared = SEARCH_BACKENDS.find((entry) => entry.id === backend.backendId);
  const search: unknown = rule.websearch;
  if (!isRecord(search) || !Array.isArray(search['backends']) || declared === undefined) return false;
  return declared.host === backend.host && declared.endpoint === backend.endpoint && declared.credentialSlot === backend.credentialSlot &&
    search['backends'].some((entry: unknown) => isRecord(entry) && entry['id'] === backend.backendId && entry['host'] === backend.host && entry['credentialSlot'] === backend.credentialSlot);
}

/** One request's native web tools and the authority that may admit them. */
export interface NativeWebStep {
  readonly authority: NativeWebAuthority;
  readonly request: NativeWebRequest;
}

/** What the gate keeps for one native web authority: at most one unredeemed ticket and one paused turn, by digest only. */
interface NativeWebAuthorityState {
  readonly bindingDigest: string;
  readonly route: RemoteExecutionRoute;
  readonly model: string;
  readonly tools: NativeWebRequest;
  readonly continuations: number;
  readonly currentBindingDigest: () => string | null;
  readonly onPausedUsage: (usage: ModelUsage | null) => void;
  outstanding: TransmitTicket | null;
  /** The last ticket issued: an earlier turn that answers late can no longer leave a pause. */
  latest: TransmitTicket | null;
  /** The only payload that may continue the paused turn, and how many of its last messages are that turn's own. */
  paused: { readonly payloadDigest: string; readonly continued: number } | null;
}

const nativeWebAuthorities = new WeakMap<NativeWebAuthority, NativeWebAuthorityState>();
const nativeWebTickets = new WeakMap<TransmitTicket, { readonly state: NativeWebAuthorityState; readonly continued: number }>();
const NATIVE_WEB_AUTHORITY_KEY: unique symbol = Symbol('native-web-authority');

/** Learning, book-less dialogue and claim extraction never use the web, whatever a rule beside them names. */
function nativeWebModeRefused(binding: EgressBindingFacts): boolean {
  return binding.policy.operationalScope === 'development-ci' || binding.learningCurationScope !== undefined ||
    binding.globalAgentScope !== undefined || binding.factualClaimScope?.stage === 'claim-extraction';
}

/**
 * The right of one attempt to send the model's own web tools (ADR 0110 §6, Issue #1771). Like a ticket book it is opened only
 * here, and its state is this module's: holding one does not admit a request, `evaluateEgress` does, one request at a time.
 * One authority serves one turn after another, as the adapter does; a new request ends whatever an earlier turn left paused.
 */
export class NativeWebAuthority {
  private constructor(key: typeof NATIVE_WEB_AUTHORITY_KEY, state: NativeWebAuthorityState) {
    if (key !== NATIVE_WEB_AUTHORITY_KEY) throw new Error('NATIVE_WEB_AUTHORITY_NOT_OPENED_BY_GATE');
    nativeWebAuthorities.set(this, state);
  }

  /**
   * Open the authority of one attempt from the selected policy's one rule for the task kind (`liveKindRule`) and the plan's
   * frozen choice. Throws when the rule names no native web for the kind, when the choice uses none or more than the rule
   * names, and for a scope or mode that never uses the web.
   *
   * `onPausedUsage` receives what each paused request used before its turn can be continued, so that the ceiling the gate
   * reads for the continuation already counts it.
   */
  static open(input: { readonly rule: AdmittedProviderRule; readonly taskKind: string; readonly choice: WebAccessChoice; readonly onPausedUsage: (usage: ModelUsage | null) => void },
    binding: EgressBindingFacts, scope: Pick<EgressAttemptScope, 'currentBindingDigest'>): NativeWebAuthority {
    const admitted = admittedNativeWeb({ ...input, route: binding.route, model: binding.model });
    if (admitted === null || nativeWebModeRefused(binding) || !DIGEST_PATTERN.test(binding.bindingDigest)) throw new Error('NATIVE_WEB_NOT_ADMITTED');
    return new NativeWebAuthority(NATIVE_WEB_AUTHORITY_KEY, { bindingDigest: binding.bindingDigest, route: binding.route as RemoteExecutionRoute, model: binding.model,
      tools: admitted.tools, continuations: admitted.continuations, currentBindingDigest: scope.currentBindingDigest, onPausedUsage: input.onPausedUsage,
      outstanding: null, latest: null, paused: null });
  }
}

/** One native request the gate has checked, before its ticket exists. `continued` counts the paused turn's messages at its end. */
interface AdmittedNativeStep { readonly state: NativeWebAuthorityState; readonly digest: string; readonly continued: number }

/**
 * Check one request's native tools: the authority is the gate's own for this binding, every tool is one it holds, the vendor
 * states the combination, the unit's breaker is intact and the Run has a ceiling that can apply. A payload that ends in the
 * model's own message is admitted only when it is, to the byte, the payload the last paused turn left to be continued.
 */
function admitNativeStep(payload: AssembledModelPayload, binding: EgressBindingFacts, scope: EgressAttemptScope, step: NativeWebStep): AdmittedNativeStep | EgressDecision {
  const state = nativeWebAuthorities.get(step.authority);
  if (state === undefined || nativeWebModeRefused(binding) || state.bindingDigest !== binding.bindingDigest || state.route !== binding.route || state.model !== binding.model)
    return refuse('native-web-not-admitted', '本次任务未获准使用模型自带的联网工具；未发送任何内容。');
  const { search, read } = step.request;
  const tools = { search: search === null ? null : state.tools.search, read: read === null ? null : state.tools.read,
    searchWithRead: search === null || read === null ? null : state.tools.searchWithRead };
  const digest = nativeWebDigest(state.route, state.model, tools);
  if ((search === null && read === null) || digest !== nativeWebDigest(state.route, state.model, step.request))
    return refuse('native-web-not-admitted', '请求所带的模型自带联网工具超出本次任务的准许；未发送任何内容。');
  if (!nativeWebCombines(tools, { functionTools: (payload.tools ?? []).length > 0, structuredOutput: false }))
    return refuse('native-web-not-admitted', '模型服务不支持在同一请求中同时使用这些工具，需要分步发送；未发送任何内容。');
  if (scope.breakerState?.() === 'tripped')
    return refuse('circuit-breaker-tripped', '联网核查未完成：工具往返已达到熔断上限；未发送任何内容。');
  if (scope.ceilingState?.() === 'not-applicable')
    return refuse('run-budget-ceiling-unset', '联网工具要求任务运行预算上限；未发送任何内容。');
  if (payload.messages.at(-1)?.role !== 'assistant') return { state, digest, continued: 0 };
  if (state.paused === null || state.paused.payloadDigest !== payloadDigest(payload, digest))
    return refuse('native-web-continuation-invalid', '没有与本请求一致的已暂停回合可以继续；未发送任何内容。');
  if (state.paused.continued > state.continuations)
    return refuse('native-web-continuation-limit', '本回合的联网查找已达到继续次数上限；未发送任何内容。');
  return { state, digest, continued: state.paused.continued };
}

/** One sent native request, in the hands of the adapter that sent it. */
export interface NativeWebTurn {
  /** How many messages at the end of the payload are this turn's earlier, paused answers. */
  readonly continued: number;
  /**
   * Record that the provider paused this turn, once, and return the one payload that continues it. Its usage is reported
   * first. The payload is only eligible: it is sent after its own gate decision, under its own ticket.
   */
  pause(continuation: AssembledMessage, usage: ModelUsage | null): AssembledModelPayload;
}

/**
 * Redeem a native web ticket exactly once, for exactly the payload and tools it was issued for. `null` — and nothing may be
 * sent — for a ticket the gate did not issue (a copy included), one already redeemed or overtaken by a later decision, another
 * payload, other tools, or a binding that is no longer current. A refused ticket is spent.
 */
export function redeemNativeWebTicket(ticket: TransmitTicket, payload: AssembledModelPayload, request: NativeWebRequest): NativeWebTurn | null {
  const issued = nativeWebTickets.get(ticket);
  if (issued === undefined || issued.state.outstanding !== ticket) return null;
  const { state, continued } = issued;
  state.outstanding = null;
  const digest = nativeWebDigest(state.route, state.model, request);
  if (state.currentBindingDigest() !== state.bindingDigest || ticket.payloadDigest !== payloadDigest(payload, digest)) return null;
  let open = true;
  return { continued, pause(continuation, usage) {
    if (!open) throw new Error('NATIVE_WEB_TURN_ALREADY_SETTLED');
    open = false;
    state.onPausedUsage(usage);
    const next = { ...payload, messages: [...payload.messages, continuation] };
    if (state.latest === ticket) state.paused = { payloadDigest: payloadDigest(next, digest), continued: continued + 1 };
    return next;
  } };
}

export type EgressDecision =
  | { readonly decision: 'transmit-local'; readonly payloadDigest: string }
  | { readonly decision: 'transmit-remote'; readonly payloadDigest: string; readonly ticket: TransmitTicket }
  | { readonly decision: 'refuse'; readonly reason: EgressRefusalReason; readonly detail: string };

export const EGRESS_REFUSED_CODE = 'AI7_EGRESS_REFUSED';

function refuse(reason: EgressRefusalReason, detail: string): EgressDecision {
  return { decision: 'refuse', reason, detail };
}

/**
 * A digest over the whole payload; recorded, never the payload itself. A text-only message contributes its text, exactly
 * as it always has; a message with any other block — a tool call or a tool result, admitted only under a rule naming the
 * platform tools — contributes its canonical blocks, so two different tool exchanges never share a digest. A request that
 * carries the provider's own web tools names them too (`nativeWebDigest`), so it never shares a digest with the same words
 * sent without them.
 */
export function payloadDigest(payload: AssembledModelPayload, nativeWeb?: string): string {
  // Never rewrite historical result digests. New controlled/tool transmissions additionally bind every wire-affecting
  // assembled field, including the adapter-private native items that replace canonical blocks during family encoding.
  if (nativeWeb !== undefined || sentReasoningEffort(payload.reasoningEffort) !== null || (payload.tools?.length ?? 0) > 0 ||
      payload.messages.some((message) => message.source.replayState !== undefined)) {
    return sha256Hex(canonicalJson({ ...(nativeWeb === undefined ? { version: 2 } : { version: 3, nativeWeb }), provider: payload.provider, model: payload.model, system: payload.system ?? null,
      reasoningEffort: sentReasoningEffort(payload.reasoningEffort), tools: payload.tools ?? [],
      messages: payload.messages.map((message) => ({ role: message.role, content: message.content,
        replayState: message.source.replayState ?? null })) }));
  }
  const texts = payload.messages.map((message) => `${message.role}\u0000${messageText(message) ?? `\u0001${canonicalJson(message.content)}`}`);
  return sha256Hex([payload.provider, payload.model, payload.system ?? '', ...texts].join('\u0002'));
}

/**
 * The digest an assistant tool-call message is accepted by (Issue #473): SHA-256 over its text and tool-call blocks in
 * order, each reduced to the fields the model produced. The execution owner records it when the adapter returns the
 * message; the gate admits the message back into history only when the digest is recorded.
 */
export function assistantToolCallDigest(content: ReadonlyArray<AssembledContentBlock>, replayState?: unknown): string {
  const blocks = content.map((block) => block.type === 'tool-call'
    ? { type: 'tool-call', id: block.id ?? null, name: block.name ?? null, arguments: block.arguments ?? null }
    : { type: block.type, text: block.text ?? null });
  return sha256Hex(canonicalJson(replayState === undefined ? blocks : { blocks, replayState }));
}

/**
 * Whether a binding carries a rule naming the platform tools under a scope that may name them: developer-live (v16 and v18) and, since
 * Provider Processing v17 and v19, ordinary-production. development-ci never names a tool.
 */
function platformToolsOf(binding: EgressBindingFacts): PlatformToolsRule | null {
  const rule = binding.platformTools ?? null;
  const scope = binding.policy.operationalScope;
  return rule !== null && (scope === 'developer-live' || scope === 'ordinary-production') ? rule : null;
}

/** Exactly the functions this binding registers: the rule's web tools, narrowed by the frozen choice, and its local tools. */
function bindingToolSchemas(binding: EgressBindingFacts, rule: PlatformToolsRule | null): ReturnType<typeof ruleNamedToolSchemas> {
  return ruleNamedToolSchemas(rule === null ? false : binding.webFunctions ?? true, binding.localTools, binding.toolSchemaVersion);
}

/**
 * The tool branch of the message walk: an assistant message carrying tool calls, or a user-role tool result. Reached only
 * under a rule naming the platform tools; every other binding keeps refusing both as the non-text messages they are.
 * Returns the refusal, or `null` when the message is admitted.
 */
function evaluateToolMessage(
  message: AssembledModelPayload['messages'][number],
  index: number,
  binding: EgressBindingFacts,
  rule: PlatformToolsRule | null,
  scope: EgressAttemptScope,
  calls: { readonly open: Map<string, PlatformToolName>; readonly seen: Set<string> },
): EgressDecision | null {
  const toolCalls = assistantToolCalls(message);
  if (toolCalls !== null) {
    if (message.source.kind !== 'model' || message.source.provider !== binding.route || message.source.model !== binding.model ||
        !toolCalls.calls.every((call) => bindingToolSchemas(binding, rule).some((schema) => schema.name === call.name)) ||
        !(scope.acceptedToolCallDigests?.has(assistantToolCallDigest(message.content, message.source.replayState)) ?? false)) {
      return refuse('payload-out-of-scope', `第 ${index + 1} 条模型工具调用不是本次尝试已接受的输出；未发送任何内容。`);
    }
    // A call id names one call for the whole history: a gateway that reuses ids would let one result answer two calls.
    for (const call of toolCalls.calls) {
      if (calls.seen.has(call.id)) return refuse('payload-out-of-scope', `第 ${index + 1} 条模型工具调用重复使用了调用标识；未发送任何内容。`);
      calls.seen.add(call.id);
      calls.open.set(call.id, call.name as PlatformToolName);
    }
    return null;
  }
  const result = toolResultOf(message);
  const tool = result === null ? undefined : calls.open.get(result.callId);
  const admitted = result === null || tool === undefined ? undefined : scope.admittedToolResults?.get(toolResultKey(result.callId, tool));
  if (result === null || tool === undefined || admitted === undefined || admitted.callId !== result.callId || admitted.tool !== tool ||
      sha256Hex(result.text) !== admitted.sha256 || Buffer.byteLength(result.text, 'utf8') !== admitted.byteCount ||
      !toolResultSourceAdmitted(admitted, rule, scope, binding)) {
    return refuse('payload-out-of-scope', `第 ${index + 1} 条工具结果不是本次尝试已取得的结果；未发送任何内容。`);
  }
  // One result per call: a second message answering the same call is not a result AI7 produced.
  calls.open.delete(result.callId);
  return null;
}

/** The key one admitted tool result is held under: the call id and the tool that call named (the review of #671). */
export function toolResultKey(callId: string, tool: PlatformToolName): string {
  return JSON.stringify([callId, tool]);
}

/** Whether a tool result's URL is one its tool may have read: the rule's search host, or a cited public page. */
function toolResultSourceAdmitted(admitted: AdmittedToolResult, rule: PlatformToolsRule | null, scope: EgressAttemptScope, binding: EgressBindingFacts): boolean {
  if (ruleNamedToolSchemas(false, binding.localTools, binding.toolSchemaVersion).some((schema) => schema.name === admitted.tool)) {
    return admitted.sourceUrl === null && admitted.byteCount <= LOCAL_TOOL_RESULT_MAX_BYTES;
  }
  if (admitted.sourceUrl === null) return true;
  if (rule === null) return false;
  if (admitted.tool === 'websearch') {
    try {
      const url = new URL(admitted.sourceUrl);
      return url.protocol === 'https:' && (url.hostname === (binding.searchBackend?.host ?? legacySearchHost(rule)) || url.hostname === binding.searchFallback?.host);
    } catch {
      return false;
    }
  }
  const canonical = canonicalPublicUrl(admitted.sourceUrl);
  return canonical !== null && canonical === admitted.sourceUrl && (scope.citationAdmits?.(canonical) ?? false);
}

/**
 * The final decision for one assembled payload. `nativeWeb` names the provider's own web tools the request is about to carry
 * (ADR 0110); every request without it is decided exactly as before.
 */
export function evaluateEgress(
  payload: AssembledModelPayload,
  binding: EgressBindingFacts,
  scope: EgressAttemptScope,
  nativeWeb?: NativeWebStep | null,
): EgressDecision {
  if (!DIGEST_PATTERN.test(binding.bindingDigest) || scope.currentBindingDigest() !== binding.bindingDigest ||
      binding.factualClaimScope?.current() === false || binding.learningCurationScope?.current() === false ||
      binding.globalAgentScope?.payloadCurrent() === false) {
    return refuse('binding-stale', '执行绑定已不是当前绑定；未发送任何内容。');
  }
  const excluded = seriesScopeRefusal(binding.seriesScopeGuard);
  if (excluded !== null) return refuse('series-retrieval-scope-changed', '书系检索范围已变化；未发送任何内容。');
  if (payload.provider !== binding.route) return refuse('route-mismatch', '请求路由与执行绑定不一致；未发送任何内容。');
  if (payload.model !== binding.model) return refuse('model-mismatch', '请求模型与执行绑定不一致；未发送任何内容。');
  if ((payload.reasoningEffort === 'off' ? null : payload.reasoningEffort ?? null) !==
      (binding.reasoningEffort === 'off' ? null : binding.reasoningEffort ?? null))
    return refuse('payload-out-of-scope', '请求思考强度与冻结的执行配置不一致；未发送任何内容。');
  if ((payload.system ?? '') !== binding.systemPrompt)
    return refuse('system-prompt-mismatch', '系统提示与冻结的任务契约不一致；未发送任何内容。');
  const native = nativeWeb === undefined || nativeWeb === null ? null : admitNativeStep(payload, binding, scope, nativeWeb);
  if (native !== null && 'decision' in native) return native;
  // A paused turn's own messages are admitted as the whole payload they were recorded in. What precedes them is read again.
  const messages = native === null || native.continued === 0 ? payload.messages : payload.messages.slice(0, -native.continued);
  if (binding.structuredTaskMessageDigest !== undefined) {
    if (!binding.ruleOutboundCategories?.has(binding.outboundDataCategory))
      return refuse('outbound-category-mismatch', '处理规则不包含此任务的数据类别。');
    const packet = messages.length === 1 && messages[0]!.role === 'user' ? messageText(messages[0]!) : null;
    if (packet === null || sha256Hex(packet) !== binding.structuredTaskMessageDigest)
      return refuse('payload-out-of-scope', '结构化请求与已经核对的输入不一致。');
  }
  const last = messages.at(-1);
  if (last?.source.kind === 'tool' && scope.breakerState?.() === 'tripped')
    return refuse('circuit-breaker-tripped', '联网核查未完成：工具往返已达到熔断上限；未发送任何内容。');
  if (last?.source.kind === 'tool' && scope.localBreakerState?.() === 'tripped')
    return refuse('circuit-breaker-tripped', '检索未完成：工具往返已达到熔断上限；未发送任何内容。');
  // Validate the actual registered tool exchange and retained provenance, independent of any policy version/category.
  const rule = platformToolsOf(binding);
  const schemas = bindingToolSchemas(binding, rule);
  if (payload.tools?.length && !toolSetEqualsPlatformSchemas(payload.tools, schemas))
    return refuse('tools-present', '工具声明与本次运行注册的工具不一致；未发送任何内容。');
  const calls = { open: new Map<string, PlatformToolName>(), seen: new Set<string>() };
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'user' && message.role !== 'assistant')
      return refuse('unknown-message-role', `第 ${index + 1} 条消息角色不在闭合集合内；未发送任何内容。`);
    if (message.source.replayState !== undefined && (message.role !== 'assistant' || message.source.kind !== 'model' ||
        message.source.provider !== binding.route || message.source.model !== binding.model ||
        !scope.acceptedToolCallDigests?.has(assistantToolCallDigest(message.content, message.source.replayState)))) {
      return refuse('payload-out-of-scope', '保留的推理续传内容不是本次尝试已接受的输出；未发送任何内容。');
    }
    const text = messageText(message);
    if (message.role === 'assistant' && text !== null &&
        (message.source.kind !== 'model' || message.source.provider !== binding.route || message.source.model !== binding.model ||
          !scope.acceptedOutputDigests.has(sha256Hex(text))))
      return refuse('payload-out-of-scope', '保留的模型输出不属于本次尝试；未发送任何内容。');
    if (message.source.kind === 'tool' || message.content.some((block) => block.type === 'tool-call' || block.type === 'tool-result')) {
      const refused = evaluateToolMessage(message, index, binding, rule, scope, calls);
      if (refused !== null) return refused;
    } else if (text === null) {
      return refuse('payload-out-of-scope', `第 ${index + 1} 条消息含非文本内容块；未发送任何内容。`);
    }
  }
  if (last?.role !== 'user') return refuse('payload-out-of-scope', '请求末尾缺少用户消息或工具结果；未发送任何内容。');
  const digest = payloadDigest(payload, native?.digest);
  if (binding.route === LOCAL_DETERMINISTIC_ROUTE) return { decision: 'transmit-local', payloadDigest: digest };
  if (binding.policy.operationalScope === 'development-ci')
    return refuse('remote-route-denied-under-v1', '开发与持续集成禁止实时传输；未发送任何内容。');
  const ceiling = scope.ceilingState?.() ?? 'unset';
  if (ceiling === 'unset' && binding.policy.operationalScope !== 'ordinary-production')
    return refuse('run-budget-ceiling-unset', '请先设置任务运行预算；未发送任何内容。');
  if (ceiling === 'reached') return refuse('run-budget-ceiling-reached', '任务运行预算上限已达到；未发送任何内容。');
  const ticket: TransmitTicket = { decision: 'transmit-remote', bindingDigest: binding.bindingDigest, payloadDigest: digest };
  if (native === null) return { decision: 'transmit-remote', payloadDigest: digest, ticket };
  // Issuing consumes the pause and overtakes any ticket still open: one native request at a time, and none of them twice.
  const issued: TransmitTicket = Object.freeze({ ...ticket, nativeWebDigest: native.digest });
  native.state.outstanding = issued;
  native.state.latest = issued;
  native.state.paused = null;
  nativeWebTickets.set(issued, { state: native.state, continued: native.continued });
  return { decision: 'transmit-remote', payloadDigest: digest, ticket: issued };
}

function refuseTool(reason: EgressRefusalReason, detail: string): PlatformToolRefusal {
  return { decision: 'refuse', reason, detail };
}

/**
 * The preconditions both platform-tool decisions share; the refusal, or what they may proceed under. Everything is read
 * from the binding, its selected rule, the scope, and the gate's own book — nothing from the call — so no caller can make a
 * narrowing compare a value with itself (#676).
 */
function platformToolPreconditions(binding: EgressBindingFacts, scope: EgressAttemptScope, book: EgressTicketBook):
  PlatformToolRefusal | { readonly rule: PlatformToolsRule; readonly state: TicketBookState } {
  if (!DIGEST_PATTERN.test(binding.bindingDigest) || scope.currentBindingDigest() !== binding.bindingDigest) {
    return refuseTool('binding-stale', '执行绑定已不是当前绑定；未发送任何内容。');
  }
  if (binding.policy.operationalScope === 'development-ci') {
    return refuseTool('remote-route-denied-under-v1', 'development-ci · Provider Processing v1 允许 0 次实时传输；未发送任何内容。');
  }
  const rule = platformToolsOf(binding);
  if (rule === null) {
    return refuseTool('platform-tools-not-named', '执行绑定的处理规则未命名平台工具；未发送任何内容。');
  }
  // A ticket goes only into a book the gate opened for exactly this binding and its rule: the rule a forwarder builds from
  // at redemption is the book's, so a decision over any other rule would name a host the request never goes to.
  const state = ticketBooks.get(book);
  if (state === undefined || state.bindingDigest !== binding.bindingDigest || canonicalJson(state.rule) !== canonicalJson(rule) || canonicalJson(state.backend ?? null) !== canonicalJson(binding.searchBackend ?? null)) {
    return refuseTool('ticket-book-foreign', '票据簿不是出口闸门为本执行绑定开立的；未发送任何内容。');
  }
  if ((scope.breakerState?.() ?? 'intact') === 'tripped') {
    return refuseTool('circuit-breaker-tripped', '本单元的工具往返已触发熔断；未发送任何内容。');
  }
  const ceiling = scope.ceilingState?.() ?? 'unset';
  if ((ceiling === 'unset' && binding.policy.operationalScope !== 'ordinary-production') || ceiling === 'not-applicable') {
    return refuseTool('run-budget-ceiling-unset', '平台工具要求非 unset 的任务运行预算上限；未发送任何内容。');
  }
  if (ceiling === 'reached') return refuseTool('run-budget-ceiling-reached', '任务运行预算上限已达到；未发送任何内容。');
  return { rule, state };
}

/**
 * The `call-search-service` decision (ADR 0080 §7.2), beside `transmit-remote`: one model-emitted `websearch` call may be
 * forwarded only to the host the binding's rule names, only with the binding's own outbound category — which must be
 * public or synthetic — only while the unit's breaker is intact and the Run's ceiling holds. The call brings only its
 * arguments: the host and the category are derived here from the selected rule and the binding (#676), never taken from
 * the caller. One decision is one single-use ticket in the gate's own book; the forwarder sends with the `fetch` the service
 * captured before installing network denial. A binding whose rule names no platform tools — every binding under Provider
 * Processing v9 — is refused before anything else is read.
 */
export function evaluateSearchServiceCall(
  request: { readonly arguments: Extract<PlatformToolArguments, { tool: 'websearch' }> },
  binding: EgressBindingFacts,
  scope: EgressAttemptScope,
  book: EgressTicketBook,
): SearchServiceDecision {
  const admitted = platformToolPreconditions(binding, scope, book);
  if ('decision' in admitted) return admitted;
  // The model searches by itself under this plan: no saved service is reached beside it (ADR 0110 §3).
  if (binding.webFunctions?.includes('websearch') === false) return refuseTool('platform-tools-not-named', '本次计划使用模型自带的搜索，不向其他检索服务发送请求。');
  if (!searchBackendAdmitted(binding, admitted.rule)) return refuseTool('platform-tools-not-named', '冻结的联网检索后端不在本规则中；未发送任何内容。');
  const ticket = issueTicket<SearchServiceTicket>(admitted.state, {
    ...(binding.searchBackend === undefined ? {} : { backend: binding.searchBackend }),
    decision: 'call-search-service',
    bindingDigest: binding.bindingDigest,
    host: binding.searchBackend?.host ?? legacySearchHost(admitted.rule),
    argumentsDigest: toolArgumentsDigest(request.arguments),
  });
  return { decision: 'call-search-service', ticket };
}

/**
 * The `fetch-public-source` decision (ADR 0074 §3) as `webfetch` rides it (ADR 0080 §7.2): one canonical public `https`
 * URL the model cited or the search returned — bounded by citations, not by a host list — under a rule naming the platform
 * tools, for a public or synthetic binding, while the breaker is intact and the ceiling holds. One decision is one
 * single-use ticket in the gate's own book, and the ticket is the only thing per-ticket host admission opens a host for.
 */
export function evaluatePublicSourceFetch(
  request: { readonly arguments: Extract<PlatformToolArguments, { tool: 'webfetch' }> },
  binding: EgressBindingFacts,
  scope: EgressAttemptScope,
  book: EgressTicketBook,
): PublicSourceDecision {
  const admitted = platformToolPreconditions(binding, scope, book);
  if ('decision' in admitted) return admitted;
  const url = canonicalPublicUrl(request.arguments.url);
  if (url === null || url !== request.arguments.url) {
    return refuseTool('fetch-target-invalid', '取回地址不是规范的公开 https 地址；未发送任何内容。');
  }
  if (!(scope.citationAdmits?.(url) ?? false)) {
    return refuseTool('fetch-target-not-cited', '取回地址不是本次尝试引用或搜索返回的来源；未发送任何内容。');
  }
  const ticket = issueTicket<PublicSourceTicket>(admitted.state, {
    decision: 'fetch-public-source',
    bindingDigest: binding.bindingDigest,
    url,
    host: new URL(url).hostname,
    argumentsDigest: toolArgumentsDigest(request.arguments),
  });
  return { decision: 'fetch-public-source', ticket };
}
