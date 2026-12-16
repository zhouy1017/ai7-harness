import { canonicalJson, isRecord, sha256Hex } from '../analysis/canonical.js';
import type { RemoteExecutionRoute } from './egress-gate.js';
import type { ProviderModelProfile, RequestShape } from './model-profile.js';
import type { AssembledMessage, AssembledModelPayload } from './payload.js';
import { canonicalPublicUrl } from './platform-tools.js';
import { resultsOf } from './search-backends/common.js';
import { nativeRequests, nativeWebOf, type NativeReadTool, type NativeWebAbility, type NativeWebTool, type WebAccessChoice, type WebCombination } from './web-access.js';

/**
 * The provider's own web search and page reading on the wire (ADR 0110, Issue #1771): what one request may carry, and what
 * its answer says happened. Each family module spells the tools and reads its own blocks; this module holds what they share.
 *
 * A request carries a native tool only when its caller names one and the transmission ticket was issued for exactly that
 * tool, so a payload that names none is assembled and read as it always was. Nothing here retries, switches to another
 * source, or decides whether a task may use the web.
 */

/** How AI7's own words mark a step sent for the web alone, and one asked again after its tool failed. */
export const NATIVE_WEB_MARKS = { search: '【联网查找步骤】', read: '【网页阅读步骤】', retry: '【联网工具重试】' } as const;

/** The native tools of one request, as the task's frozen choice holds them. */
export interface NativeWebRequest {
  readonly search: NativeWebTool | null;
  readonly read: NativeReadTool | null;
  readonly searchWithRead: WebCombination | null;
}

/** The requests a frozen choice becomes: at most one beside the task's own request, and the steps that travel alone. */
export function nativeWebRequests(choice: WebAccessChoice, task: { readonly functionTools: boolean; readonly structuredOutput: boolean }): {
  readonly withTask: NativeWebRequest | null;
  readonly onTheirOwn: ReadonlyArray<NativeWebRequest>;
} {
  const requestOf = (abilities: ReadonlyArray<NativeWebAbility>): NativeWebRequest => {
    const search = abilities.includes('search') && choice.search.source === 'model-native' ? choice.search.tool : null;
    const read = abilities.includes('read') && choice.read.source === 'model-native' ? choice.read.tool : null;
    return { search, read, searchWithRead: search !== null && read !== null ? choice.searchWithRead : null };
  };
  const { withTask, onTheirOwn } = nativeRequests(choice, task);
  return { withTask: withTask.length === 0 ? null : requestOf(withTask), onTheirOwn: onTheirOwn.map(requestOf) };
}

/**
 * The addresses of one page-reading step, split so that no request names more than the tool reads. A provider passes over
 * the surplus without saying so. `refused` holds what is not a public HTTPS address and is never sent.
 */
export function nativeReadSteps(tool: NativeReadTool, addresses: ReadonlyArray<string>): {
  readonly steps: ReadonlyArray<ReadonlyArray<string>>;
  readonly refused: ReadonlyArray<string>;
} {
  const admitted = [...new Set(addresses.map(canonicalPublicUrl).filter((url) => url !== null))];
  const size = tool.maxAddresses ?? Math.max(1, admitted.length);
  const steps: string[][] = [];
  for (let index = 0; index < admitted.length; index += size) steps.push(admitted.slice(index, index + size));
  return { steps, refused: addresses.filter((address) => canonicalPublicUrl(address) === null) };
}

/** The same request with only the abilities `keep` admits, or `null` when none is left. */
export function narrowedRequest(request: NativeWebRequest, keep: (ability: NativeWebAbility) => boolean): NativeWebRequest | null {
  const search = keep('search') ? request.search : null, read = keep('read') ? request.read : null;
  return search === null && read === null ? null : { search, read, searchWithRead: search !== null && read !== null ? request.searchWithRead : null };
}

/** What a transmission ticket must name before a request may carry a native tool. */
export function nativeWebDigest(route: RemoteExecutionRoute, model: string, request: NativeWebRequest): string {
  return sha256Hex(canonicalJson({ route, model, search: request.search?.definition ?? null, read: request.read?.definition ?? null }));
}

/** The tool objects each family's encoder and reader implement. A declaration of any other object is refused, never guessed at. */
const IMPLEMENTED: Readonly<Record<RequestShape, Readonly<Record<NativeWebAbility, (definition: Readonly<Record<string, unknown>>) => boolean>>>> = {
  'openai-responses': { search: (tool) => tool.type === 'web_search', read: () => false },
  'anthropic-messages': {
    search: (tool) => tool.name === 'web_search' && /^web_search_\d{8}$/u.test(String(tool.type)),
    read: (tool) => tool.name === 'web_fetch' && /^web_fetch_\d{8}$/u.test(String(tool.type)),
  },
  'google-generate-content': {
    search: (tool) => Object.keys(tool).join() === 'google_search',
    read: (tool) => Object.keys(tool).join() === 'url_context',
  },
  'openai-chat-completions': { search: (tool) => tool.type === 'deepseek_web_search', read: (tool) => tool.type === 'deepseek_read_url' },
};

/** Whether the vendor states that one request may carry all of this together. The gate and the adapter both ask. */
export function nativeWebCombines(request: NativeWebRequest, beside: { readonly functionTools: boolean; readonly structuredOutput: boolean }): boolean {
  const tools = [request.search, request.read].filter((tool) => tool !== null);
  return (tools.length < 2 || request.searchWithRead === 'same-request') &&
    (!beside.functionTools || tools.every((tool) => tool.withFunctionTools === 'same-request')) &&
    (!beside.structuredOutput || tools.every((tool) => tool.withStructuredOutput === 'same-request'));
}

/**
 * The tool objects one request carries, search first, or a refusal. The channel must declare each ability for this exact
 * model now, and the frozen tool must name the model too: a gateway never inherits its vendor's tools. Whatever the vendor
 * does not state to combine is refused here and belongs in a request of its own.
 */
export function nativeWebDefinitions(model: ProviderModelProfile, payload: AssembledModelPayload, request: NativeWebRequest | null | undefined): ReadonlyArray<Readonly<Record<string, unknown>>> {
  if (request === null || request === undefined) return [];
  const declared = nativeWebOf(model.route, model.model);
  const tools = (['search', 'read'] as const).flatMap((ability) => {
    const tool = request[ability];
    if (tool === null) return [];
    if (declared[ability] === null || !tool.models.includes(model.model) || !IMPLEMENTED[model.capabilities.requestShape][ability](tool.definition)) {
      throw new Error('PROVIDER_NATIVE_WEB_UNDECLARED');
    }
    return [tool];
  });
  if (tools.length === 0) throw new Error('PROVIDER_NATIVE_WEB_UNDECLARED');
  if (!nativeWebCombines(request, { functionTools: (payload.tools ?? []).length > 0, structuredOutput: model.capabilities.structuredOutput !== 'none' })) {
    throw new Error('PROVIDER_NATIVE_WEB_COMBINATION_REFUSED');
  }
  return tools.map((tool) => tool.definition);
}

/**
 * One place the provider says it used. `page` is the page's own address. `provider-redirect` is an address of the provider
 * that leads to the page, so the page itself is known only after following it. `provider-feed` is a data feed with no page.
 * None of them is the retained original: this computer keeps that (ADR 0110 §4).
 */
export interface NativeWebSource {
  readonly url: string | null;
  readonly title: string;
  readonly kind: 'page' | 'provider-redirect' | 'provider-feed';
}

export type NativeWebCallOutcome =
  /** `sources` is `null` where the provider lists sources for the answer but not for the call. */
  | { readonly state: 'succeeded'; readonly sources: ReadonlyArray<NativeWebSource> | null }
  /** The search ran and the provider returned an empty list. That is an answer, never a failure. */
  | { readonly state: 'empty' }
  | { readonly state: 'failed'; readonly code: string }
  /** Not run yet: the provider runs it once the turn continues, and its result comes back under the same `id`. */
  | { readonly state: 'pending' };

export interface NativeWebCall {
  readonly id: string | null;
  /** The declared tool that made the call. A page opened while searching is part of `search`. */
  readonly ability: NativeWebAbility;
  readonly action: 'search' | 'open-page' | 'find-in-page' | 'read';
  /** Composed by the model from what it was sent: protected content, never for a log. Empty for a result whose call came earlier. */
  readonly queries: ReadonlyArray<string>;
  readonly address: string | null;
  readonly outcome: NativeWebCallOutcome;
}

/** Which source a stretch of the answer cites. `answer` is a UTF-16 range of the answer text, or `null` when it cannot be placed. */
export interface NativeWebCitation {
  readonly source: NativeWebSource;
  readonly answer: { readonly start: number; readonly end: number } | null;
}

/**
 * How often the provider ran its tools, beside the token usage and never added to it. `provider-reported` is the provider's
 * own count, `counted-calls` the calls this answer lists, and `null` a number the provider does not state.
 */
export interface NativeWebUsage {
  readonly searches: number | null;
  readonly reads: number | null;
  readonly basis: 'provider-reported' | 'counted-calls' | 'not-reported';
}

/** What one family's reader takes from a response, before the shared finishing. */
export interface NativeWebWire {
  readonly calls: ReadonlyArray<NativeWebCall>;
  readonly citations: ReadonlyArray<NativeWebCitation>;
  readonly usage: NativeWebUsage;
  /** The answer text the citation ranges were measured on. */
  readonly text: string;
  /** Sources the provider lists for the whole answer. */
  readonly sources?: ReadonlyArray<NativeWebSource>;
  readonly turn?: NativeWebReading['turn'];
  readonly continuation?: ReadonlyArray<Record<string, unknown>>;
  readonly searchSuggestions?: NativeWebReading['searchSuggestions'];
}

/**
 * What one response says about the provider's own web tools. Page text, snippets, quoted text and encrypted fields are left
 * out on purpose: none of them may stand in for the original page.
 */
export interface NativeWebReading {
  readonly provenance: { readonly route: RemoteExecutionRoute; readonly model: string; readonly requestDigest: string };
  readonly offered: ReadonlyArray<NativeWebAbility>;
  readonly calls: ReadonlyArray<NativeWebCall>;
  /** Every source once, whether a call, the answer or a citation names it. */
  readonly sources: ReadonlyArray<NativeWebSource>;
  readonly citations: ReadonlyArray<NativeWebCitation>;
  /** `paused`: send `continuation` back as the last message. `awaiting-functions`: return the function results first. */
  readonly turn: 'complete' | 'paused' | 'awaiting-functions';
  readonly continuation: AssembledMessage | null;
  /**
   * Google's Search Suggestions: third-party HTML and CSS that its terms require beside an answer grounded in Google Search.
   * `missing` says the answer is grounded and the response carried none. `null` where no such duty exists.
   */
  readonly searchSuggestions: { readonly state: 'provided'; readonly html: string } | { readonly state: 'missing' } | null;
  readonly usage: NativeWebUsage;
}

/** A provider's error code as a short token; anything else is `unspecified`, so no response text travels as a code. */
export function nativeErrorCode(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(value) ? value : 'unspecified';
}

/** One source under the search backends' own address check, or `null` when the address is no public web page. */
export function nativeSource(url: unknown, title: unknown, kind: 'page' | 'provider-redirect' = 'page'): NativeWebSource | null {
  const hit = resultsOf([{ url, title }])?.[0];
  return hit === undefined ? null : { url: hit.url, title: hit.title, kind };
}

/** A search's outcome from the list the provider returned: an empty list is `empty`, and no list is `sources: null`. */
export function nativeSearchOutcome(list: unknown): NativeWebCallOutcome {
  if (!Array.isArray(list)) return { state: 'succeeded', sources: null };
  if (list.length === 0) return { state: 'empty' };
  return { state: 'succeeded', sources: list.filter(isRecord).flatMap((item): NativeWebSource[] => {
    // OpenAI labels a real-time feed by name and gives it no address.
    if (typeof item.url !== 'string' && typeof item.name === 'string') return [{ url: null, title: item.name, kind: 'provider-feed' }];
    const source = nativeSource(item.url, item.title);
    return source === null ? [] : [source];
  }) };
}

export function nativeStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
}

export function nativeCount(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

/** A range counted in code points, as a UTF-16 range `base` characters into the answer; `null` when it does not fit the text. */
export function codePointRange(text: string, start: unknown, end: unknown, base = 0): NativeWebCitation['answer'] {
  const points = Array.from(text);
  if (nativeCount(start) === null || nativeCount(end) === null || (start as number) >= (end as number) || (end as number) > points.length) return null;
  const from = points.slice(0, start as number).join('').length;
  return { start: base + from, end: base + from + points.slice(start as number, end as number).join('').length };
}

/** Finish one reading: settle the calls, place the citations on the text the model's answer is read as, and join the sources. */
export function nativeWebReading(input: {
  readonly wire: NativeWebWire;
  readonly request: NativeWebRequest;
  readonly model: ProviderModelProfile;
  readonly requestDigest: string;
  /** The answer text everything above the adapter sees. */
  readonly answerText: string;
  /** A replayed recording spent nothing in this turn. */
  readonly replayed: boolean;
}): NativeWebReading {
  const { wire, model } = input;
  const turn = wire.turn ?? 'complete';
  // A call without a result in a finished turn never ran to its end.
  const calls = wire.calls.map((call) => call.outcome.state === 'pending' && turn === 'complete'
    ? { ...call, outcome: { state: 'failed' as const, code: 'unfinished' } } : call);
  const citations = wire.text === input.answerText ? wire.citations : wire.citations.map((citation) => ({ ...citation, answer: null }));
  const sources = new Map<string, NativeWebSource>();
  for (const source of [...calls.flatMap((call) => call.outcome.state === 'succeeded' ? call.outcome.sources ?? [] : []),
    ...wire.sources ?? [], ...citations.map((citation) => citation.source)]) {
    const key = source.url ?? `${source.kind}:${source.title}`;
    if (!sources.has(key)) sources.set(key, source);
  }
  return {
    provenance: { route: model.route, model: model.model, requestDigest: input.requestDigest },
    offered: (['search', 'read'] as const).filter((ability) => input.request[ability] !== null),
    calls, sources: [...sources.values()], citations, turn,
    continuation: turn !== 'paused' || wire.continuation === undefined ? null : {
      role: 'assistant', content: [{ type: 'text', text: wire.continuation.map((block) => block.type === 'text' ? String(block.text) : '').join('') }],
      source: { kind: 'model', provider: model.route, model: model.model,
        replayState: { family: model.capabilities.requestShape, items: wire.continuation } },
    },
    searchSuggestions: wire.searchSuggestions ?? null,
    usage: input.replayed ? { searches: 0, reads: 0, basis: wire.usage.basis } : wire.usage,
  };
}

/**
 * How one ability fared in one response, for the owner of the retry and of 「未能联网核实」. A search is judged by its search
 * calls: a page it could not open is in `calls` and does not make the search a failure. `not-used` says the model made no
 * such call, so nothing was checked, and an answer without one proves nothing about the web. A page that failed and was then read
 * in the same answer has been read.
 */
export function nativeAbilityState(reading: NativeWebReading, ability: NativeWebAbility): 'not-used' | 'worked' | 'partly-failed' | 'failed' | 'unfinished' {
  const calls = reading.calls.filter((call) => call.ability === ability && (ability === 'read' || call.action === 'search'));
  const opened = new Set(calls.flatMap((call) => ability === 'read' && call.address !== null && call.outcome.state === 'succeeded' ? [call.address] : []));
  const states = calls.filter((call) => call.outcome.state !== 'failed' || call.address === null || !opened.has(call.address)).map((call) => call.outcome.state);
  if (states.length === 0) return 'not-used';
  if (states.includes('pending')) return 'unfinished';
  const failed = states.filter((state) => state === 'failed').length;
  return failed === 0 ? 'worked' : failed === states.length ? 'failed' : 'partly-failed';
}
