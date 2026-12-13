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

export type NativeWebAbility = 'search' | 'read';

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
  /** The abilities this step tried again after they had failed for the same unit or claim (ADR 0110 §3). Absent when none. */
  readonly retries?: ReadonlyArray<NativeWebAbility>;
}

/**
 * One ability that ended without success for one unit or claim: what depended on it is 未能联网核实. `failed` is the provider's
 * own failure, `no-answer` a request that brought nothing readable, `unfinished` a turn that was not continued to its end.
 * Not calling a tool and finding nothing are neither: they are read from the ability's `state`.
 */
export interface NativeWebUnverifiedPart {
  readonly ability: NativeWebAbility;
  readonly reason: 'failed' | 'no-answer' | 'unfinished';
  /** Whether the one retry was spent. `false` when a stop, a limit of the task or a lost connection came first. */
  readonly retried: boolean;
  readonly unitOrdinal: number | null;
  readonly claimId: string | null;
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
  /** Every part that stays 未能联网核实, retries counted. A retained original page never removes an entry. */
  readonly unverified: ReadonlyArray<NativeWebUnverifiedPart>;
  readonly steps: ReadonlyArray<NativeWebStepRecord & { readonly unitOrdinal: number | null; readonly claimId: string | null; readonly attemptIndex: number }>;
}

/** One step as a review shows it: of Google's Search Suggestions only whether they came, never their HTML. */
export type NativeWebReviewStep = Omit<RunReportNativeWebProjection['steps'][number], 'searchSuggestions'> & {
  readonly searchSuggestions: { readonly state: 'provided' | 'missing' } | null;
};

/** The whole account of a Run Report as any window reads it: every step, and no third-party HTML in any of them. */
export type RunReportNativeWebReading = Omit<RunReportNativeWebProjection, 'steps'> & { readonly steps: ReadonlyArray<NativeWebReviewStep> };

/**
 * The same account a sealed Run Report keeps, for the reader of a review. Sources and citations stand in their sealed order; an
 * address that is no public `https` page is `null`. `unverified` is always whole, `steps` come in pages.
 */
export interface NativeWebReviewReport {
  readonly runRecordId: string;
  /** The digest of the sealed report every page was read from. */
  readonly reportDigest: string;
  readonly nativeWeb: Omit<RunReportNativeWebProjection, 'steps' | 'unverified'> & {
    /** `findingId` is the `findingId` of the factual result about the same claim, and `null` for a part that checks no claim. */
    readonly unverified: ReadonlyArray<NativeWebUnverifiedPart & { readonly findingId: string | null }>;
    readonly steps: ReadonlyArray<NativeWebReviewStep>;
  };
  /** The position of `steps[0]` in the sealed report, and that of the next page; `null` at the end. */
  readonly firstStep: number;
  readonly nextStep: number | null;
}

/**
 * On a Task or on one of its results: its own settled Run, only when that Run's sealed report tells what the model's web tools
 * did, failures included. A result names the Run that produced it and never a later one. It is what `inspectNativeWebSwitch` reads.
 */
export interface NativeWebRunReference { readonly nativeWebRunRecordId?: string }

/** Where the editor may send one failed ability instead. `setup-required` opens settings and starts nothing. */
export type NativeWebSwitchTarget =
  | { readonly source: 'configured-backend'; readonly backendId: string }
  | { readonly source: 'this-computer' }
  /** No saved search service is usable. `backendId` names the one the editor selected, when there is one. */
  | { readonly source: 'setup-required'; readonly backendId: string | null };

/**
 * What one press would start: the same Task from its beginning, under a plan of its own, not only the part that failed. The
 * words are those of 先看计划. An interface states all of it beside the press.
 */
export interface NativeWebSwitchScope {
  readonly task: 'review-run' | 'writing' | 'initial-evaluation' | 'readers-report' | 'evaluation-rewrite';
  /** The one review category the new Run covers; `null` for another Task and for a composite procedure, which runs whole. */
  readonly categoryId: string | null;
  readonly scope: string;
  readonly units: number;
  readonly reference: string;
  readonly send: string;
  readonly usage: string;
}

/** One failed ability of one settled Run, and what pressing 改用 would do now. Nothing is used until the editor presses. */
export interface NativeWebSwitchOffer {
  readonly ability: NativeWebAbility;
  readonly to: NativeWebSwitchTarget;
  /** `null` only where setup comes first and a press starts nothing. */
  readonly starts: NativeWebSwitchScope | null;
  /** The offer exactly as read: the Run, the ability, the target and all of `starts`. Send it back with the press. */
  readonly digest: string;
}

export interface NativeWebSwitchProjection {
  readonly bookId: string;
  readonly runRecordId: string;
  /** At most one per ability, search first; empty when nothing native failed or the Task can no longer be started again. */
  readonly offers: ReadonlyArray<NativeWebSwitchOffer>;
  /** What the Run's own web tools did, whether or not anything failed; `null` without a sealed report or without such a tool. */
  readonly report: NativeWebReviewReport | null;
}

/**
 * What one press did. Only `started` sends anything: a new Task under a plan of its own, whose one failed ability goes to the
 * offered source. The failed Run, its plan and every setting stay as they are.
 */
export type NativeWebSwitchResult =
  | { readonly outcome: 'started'; readonly task: { readonly kind: NativeWebSwitchScope['task']; readonly ref: string } }
  /** The Run, its Task or the target is no longer what the digest named. Read the offers again. */
  | { readonly outcome: 'stale' }
  /** This Run has no such failure, or its task may not use the web. */
  | { readonly outcome: 'not-permitted' }
  | { readonly outcome: 'setup-required'; readonly backendId: string | null };

/** The two calls as a window makes them: the Book is always the one the window's own route names. */
export interface NativeWebSwitchApi {
  inspectNativeWebSwitch(input: Omit<NativeWebSwitchOperations['inspectNativeWebSwitch']['input'], 'bookId'>): Promise<NativeWebSwitchProjection>;
  switchFailedNativeWeb(input: Omit<NativeWebSwitchOperations['switchFailedNativeWeb']['input'], 'bookId'>): Promise<NativeWebSwitchResult>;
}

export interface NativeWebSwitchOperations {
  /** Read-only. `fromStep` asks for a later page of the report's steps and is `nextStep` of the page before. */
  inspectNativeWebSwitch: { input: { bookId: string; runRecordId: string; fromStep?: number }; output: NativeWebSwitchProjection };
  /** One press for one ability of one Run. Repeating `clientCommandId` answers as the first press did and starts nothing again. */
  switchFailedNativeWeb: {
    input: { bookId: string; runRecordId: string; ability: NativeWebAbility; digest: string; clientCommandId: string };
    output: NativeWebSwitchResult;
  };
}
