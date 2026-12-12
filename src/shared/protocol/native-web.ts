/**
 * What the selected model's own web tools did for one Run (ADR 0110, Issue #1771), as its records and Run Report keep it.
 * No query is kept: the model composes it from protected text. A source listed here is the provider's word that it used the
 * page; the page's original text is kept only by this computer's own evidence record.
 */
export type NativeWebAbilityState =
  /** The tool was offered and the model made no call: nothing was checked. */
  | 'not-called'
  /** The search ran and the provider returned an empty list. An answer, not a failure. */
  | 'no-results'
  | 'worked' | 'partly-failed' | 'failed'
  /** The provider paused and the turn was not continued to its end. */
  | 'unfinished'
  /** The plan uses the ability, but no request of this Run could carry it. */
  | 'unavailable';

export interface NativeWebSourceRecord {
  readonly url: string | null;
  readonly title: string;
  /** `provider-redirect` is the provider's own address for the page, `provider-feed` a data feed with no page. */
  readonly kind: 'page' | 'provider-redirect' | 'provider-feed';
}

/** Tool charges, beside the token usage and never added to it. `null` is a number the provider does not state. */
export interface NativeWebCharges {
  readonly searches: number | null;
  readonly reads: number | null;
  readonly basis: 'provider-reported' | 'counted-calls' | 'not-reported';
}

/** One answered step: the task's own request with its tools, or a lookup sent by itself because the model cannot combine them. */
export interface NativeWebStepRecord {
  readonly step: 'with-task' | 'search' | 'read';
  /** Only the abilities this step offered. */
  readonly states: { readonly search?: NativeWebAbilityState; readonly read?: NativeWebAbilityState };
  /** The provider's short error codes, one per failed call; `request-failed` when the request brought no readable answer. */
  readonly failures: ReadonlyArray<{ readonly ability: 'search' | 'read'; readonly code: string; readonly address: string | null }>;
  readonly sources: ReadonlyArray<NativeWebSourceRecord>;
  /** `answer` is a UTF-16 range of the step's answer text, or `null` when it cannot be placed. */
  readonly citations: ReadonlyArray<{ readonly source: NativeWebSourceRecord; readonly answer: { readonly start: number; readonly end: number } | null }>;
  /** Google's Search Suggestions, third-party HTML its terms require beside a grounded answer. */
  readonly searchSuggestions: { readonly state: 'provided'; readonly html: string } | { readonly state: 'missing' } | null;
  readonly charges: NativeWebCharges;
  /** How often the provider paused and was continued; each was a request of its own. */
  readonly continuations: number;
}

/** What one recorded turn's steps were, in order. `claimId` names the factual claim when the turn verified one. */
export interface TurnNativeWeb {
  readonly claimId?: string;
  readonly steps: ReadonlyArray<NativeWebStepRecord>;
}

/** Where the plan took an ability from, and how it fared when it was the model's own. */
export interface RunReportNativeAbility {
  readonly source: 'model-native' | 'configured-backend' | 'this-computer' | 'not-permitted' | 'setup-required';
  readonly state: NativeWebAbilityState | null;
}

export interface RunReportNativeWebProjection {
  readonly route: string;
  readonly model: string;
  readonly search: RunReportNativeAbility;
  readonly read: RunReportNativeAbility;
  readonly charges: NativeWebCharges;
  readonly continuations: number;
  readonly steps: ReadonlyArray<NativeWebStepRecord & { readonly unitOrdinal: number | null; readonly claimId: string | null; readonly attemptIndex: number }>;
}
