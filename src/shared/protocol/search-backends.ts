import type { ModelCredentialOperationState } from '../protocol.js';

/**
 * 设置 › 模型服务 › 联网检索 (Issue #883) and its one closed direct-search candidate (Issue #1055 into W22-S10a #1181): the
 * shipped backends with their measured profiles, the editor's choice, and a candidate that is declared, disclosed as 未实测
 * and reachable only by the selected policy's fixed connection test — never by a Task, a selection or the default.
 */
export interface SearchBackendConnectionProjection {
  backendId: string;
  credentialReference: string | null;
  credentialOperationState: ModelCredentialOperationState;
  selected: boolean;
  selectedAt: string;
}

/** The closed candidate identifiers a probe request may name; anything else is refused at the frame. */
export const SEARCH_CANDIDATE_IDS = ['deepseek-direct-search-v1', 'openai-native-search-v1', 'anthropic-native-search-v1'] as const;
export type SearchCandidateId = (typeof SEARCH_CANDIDATE_IDS)[number];

export interface SearchBackendCandidateProjection {
  backendId: string;
  candidateId: SearchCandidateId;
  revision: number;
  name: string;
  measurement: 'not-measured';
  endpoint: string;
  protocol: 'deepseek-direct-search' | 'openai-responses-web-search' | 'anthropic-messages-web-search';
  /** The candidate's own digest; the legacy backend's digest excludes its namespace. */
  configurationDigest: string;
  /** Declared, not measured: the vendor documents both; neither serves a Task in this build. */
  capabilities: { search: true; fetch: boolean };
  selectable: false;
  price: string;
  /** Plain-language disclosure lines, shown before the connection test. */
  disclosure: readonly string[];
}

/**
 * Where one plan's search and page reading come from (ADR 0110, Issue #1771), frozen apart. `model-native` is the selected
 * model's own ability, `configured-backend` the saved service `webToolsBackend` names, `this-computer` AI7's own page reading.
 * `originalPages` says who keeps a cited page's text: never the provider. Absent in every plan older than policy v39.
 */
export interface FrozenWebAccess {
  readonly search: { readonly source: 'not-permitted' | 'model-native' | 'configured-backend' | 'setup-required' };
  readonly read: { readonly source: 'not-permitted' | 'model-native' | 'this-computer' };
  readonly originalPages: 'this-computer' | 'none';
}

/**
 * The 备用来源 a Plan froze beside `webToolsBackend` under Provider Processing v32 (Issue #1226; ADR 0094 §2): the one fallback
 * the Run's search binding may send the same canonical query to after the default failed twice on an admitted class.
 */
export interface FrozenWebToolsFallback {
  backendId: string;
  host: string;
  configurationDigest: string;
  credentialReference: string;
  selectedAt: string;
}

/** Choose the default backend, or (Issue #1226) with `role: 'fallback'` the one 备用来源 — `null` clears it. */
export type SearchBackendSelectionInput = { backendId: string; role?: undefined; alwaysUseSelectedBackend?: boolean } | { backendId: string | null; role: 'fallback'; alwaysUseSelectedBackend?: never };

export interface SearchBackendSettingsProjection {
  selectedBackendId: string;
  /** Default off: prefer the configured backend over a ready native model channel. */
  alwaysUseSelectedBackend?: boolean;
  /** The one 备用来源 a Plan freezes beside the default (Issue #1226), or `null`; never the default itself. */
  fallbackBackendId: string | null;
  backends: ReadonlyArray<{
    backendId: string;
    name: string;
    rank: number;
    host: string;
    reachable: boolean;
    p50Ms: number | null;
    price: string;
    keyRequired: boolean;
    chineseHitRate: number;
    internationalHitRate: number;
    note: string | null;
    connection: SearchBackendConnectionProjection;
  }>;
  candidates: readonly SearchBackendCandidateProjection[];
  /**
   * What the model the main roles now use can do on the web by itself under the active policy (ADR 0110, Issue #1771), stated
   * per exact model. An ability, not the source in use: `alwaysUseSelectedBackend` still sends every search to the selected
   * service. `untested` is known from the vendor's documentation only. Absent when no usable model or no such policy is bound.
   */
  nativeWeb?: { readonly search: NativeWebStanding; readonly read: NativeWebStanding };
}

export type NativeWebStanding = 'verified' | 'untested' | 'none';

/**
 * What one candidate connection test ended as, sanitized: a valid answer with results or with none, a body that is not the
 * documented shape, an HTTP rejection (its status only, never the provider's body or a guessed account cause), or a transport
 * that was interrupted or ended unknown.
 */
export type SearchCandidateProbeOutcome = 'succeeded' | 'succeeded-empty' | 'malformed-response' | 'http-rejected' | 'transport-interrupted' | 'transport-unknown';

export interface SearchBackendProbeProjection {
  backendId: string;
  reachable: boolean;
  latencyMs: number;
  resultCount: number;
  results: ReadonlyArray<{ title: string; url: string }>;
  failure: string | null;
  /** Present only for a candidate's connection test: the exact contract the results are qualified by. */
  candidate?: {
    candidateId: SearchCandidateId;
    endpoint: string;
    protocol: SearchBackendCandidateProjection['protocol'];
    configurationDigest: string;
    outcome: SearchCandidateProbeOutcome;
    httpStatus: number | null;
  };
}

/**
 * The selected policy's `searchConnectionTest` (ordinary-production since v28; the #1055 purpose), read whole by the launch:
 * the exact candidate, its fixed arguments and bounds, and the scopes that refuse it before ticket, credential or transport.
 */
export interface SearchConnectionTestPolicy {
  /** v34: additional native probes and the explicitly admitted DeepSeek model-slot reuse. */
  readonly candidates?: ReadonlyArray<SearchConnectionTestPolicy>;
  readonly credentialFallbackSlot?: string;
  readonly ruleId: 'ordinary-production-direct-search-connection-test';
  readonly purpose: 'fixed-public-search-connection-test';
  readonly backendId: string;
  readonly candidateId: string;
  readonly endpoint: string;
  readonly method: 'POST';
  readonly protocol: SearchBackendCandidateProjection['protocol'];
  readonly credentialSlot: string;
  readonly headerForm: 'authorization-bearer' | 'x-api-key' | 'x-subscription-token';
  readonly arguments: { readonly query: string; readonly count: number; readonly need_content: false };
  readonly argumentsCanonicalSha256: string;
  readonly maximumRequests: 1;
  readonly timeoutMilliseconds: number;
  readonly responseMaxBytes: number;
  readonly resultsMaximum: number;
  readonly titleMaximumCharacters: number;
  readonly urlMaximumCharacters: number;
  readonly rejectedOperationalScopes: ReadonlyArray<'development-ci' | 'fixture-recording' | 'developer-live'>;
}
