import { describe, expect, it } from 'vitest';
import { CONTEXT_WINDOW_EXCEEDED_CODE, INVALID_CREDENTIAL_CODE, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import { BASELINE_PROMPT_CONTRACT_DIGEST } from '../../src/service/analysis/contract.js';
import { AI7_FAILURE_CODES } from '../../src/service/provider/classification.js';
import { CredentialBroker } from '../../src/service/provider/credential-broker.js';
import { DeepSeekOpenAiCompatibleAdapter, NATIVE_WEB_TURN_PAUSED, PROVIDER_ROUTE_PROFILES, assembleProviderRequest } from '../../src/service/provider/deepseek-adapter.js';
import type { RemoteExecutionRoute, TransmitTicket } from '../../src/service/provider/egress-gate.js';
import { modelProfileFor, type ProviderModelProfile } from '../../src/service/provider/model-profile.js';
import { nativeAbilityState, nativeReadSteps, nativeWebDigest, nativeWebRequests, type NativeWebRequest } from '../../src/service/provider/native-web.js';
import type { AssembledMessage, AssembledModelPayload } from '../../src/service/provider/payload.js';
import { PLATFORM_TOOL_SCHEMAS } from '../../src/service/provider/platform-tools.js';
import { chooseWebAccess, nativeWebOf } from '../../src/service/provider/web-access.js';
import { installNodeNetworkDenial } from '../../src/shared/network-denial.js';
import { nativeTicket, openNative } from '../support/native-web.js';
import { anonymousPlatformTools } from '../support/platform-tools.js';

/**
 * The provider's own web tools on the wire (ADR 0110, #1771 W2a). Every response here is synthetic and spelled after the
 * vendors' public documentation as read on 2026-12-12. No provider was called: the network is denied and the credential is
 * a placeholder.
 */

installNodeNetworkDenial();

const OPENAI = ['openai-platform', 'gpt-6.2-sol'] as const;
const CLAUDE = ['anthropic-claude', 'claude-opus-5-5'] as const;
const GEMINI = ['google-gemini', 'gemini-4-argon'] as const;
const DEEPSEEK = ['deepseek-open-platform', 'deepseek-flash'] as const;
type Channel = readonly [RemoteExecutionRoute, string];
type Json = Record<string, unknown>;

const PAGE = 'https://www.gutenberg.org/ebooks/1';
const OTHER = 'https://www.gutenberg.org/ebooks/2';
/** One of AI7's own functions, beside which a native tool may travel. */
const LOOKUP = PLATFORM_TOOL_SCHEMAS.find((schema) => schema.name === 'webfetch')!;
const ASK: AssembledMessage = { role: 'user', content: [{ type: 'text', text: '合成问题。' }], source: { kind: 'user' } };

/** The channel's model without structured output, which is how a request that carries a native tool is sent. */
const modelOf = ([route, model]: Channel): ProviderModelProfile => {
  const profile = modelProfileFor(route, model)!;
  return { ...profile, capabilities: { ...profile.capabilities, structuredOutput: 'none' } };
};
const choiceOf = ([route, model]: Channel, permission = { search: true, read: true }) =>
  chooseWebAccess({ permission, native: nativeWebOf(route, model), settings: { connections: [], alwaysUseSelected: false } });
const requestOf = (channel: Channel, ...abilities: ReadonlyArray<'search' | 'read'>): NativeWebRequest => {
  const { withTask, onTheirOwn } = nativeWebRequests(choiceOf(channel, { search: abilities.includes('search'), read: abilities.includes('read') }), { functionTools: false, structuredOutput: false });
  return withTask ?? onTheirOwn[0]!;
};
const payloadOf = ([route, model]: Channel, extra: Partial<AssembledModelPayload> = {}): AssembledModelPayload => ({ provider: route, model, system: '合成系统提示。', messages: [ASK], ...extra });
function bodyOf(channel: Channel, nativeWeb: NativeWebRequest | null | undefined, extra: Partial<AssembledModelPayload> = {}, model = modelOf(channel)): Json {
  const context = { attribution: {}, promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST, sessionId: 'synthetic-session', ...(nativeWeb === undefined ? {} : { nativeWeb }) };
  return JSON.parse(assembleProviderRequest(PROVIDER_ROUTE_PROFILES[channel[0]], model, payloadOf(channel, extra), context).body) as Json;
}

/** One turn over a stub transport. The real gate issues the ticket, by default for exactly what the request carries. */
async function turn(channel: Channel, nativeWeb: NativeWebRequest | null, response: unknown, options: { ticket?: TransmitTicket | null; tools?: unknown[]; replayed?: boolean } = {}) {
  const profile = PROVIDER_ROUTE_PROFILES[channel[0]];
  const payload = payloadOf(channel, options.tools === undefined ? {} : { tools: options.tools });
  const ticket = 'ticket' in options ? options.ticket! : ticketFor(channel, nativeWeb, payload);
  const sent: Json[] = [];
  const adapter = new DeepSeekOpenAiCompatibleAdapter({
    broker: new CredentialBroker({ resolve: async () => 'placeholder-not-a-credential' }),
    slotBinding: { bindingDigest: 'a'.repeat(64), modelRole: 'Main Editorial Role', slot: profile.credentialSlot, credentialReference: 'c8c4e0f8-27dd-45ad-8c60-580a5d58b799' },
    tickets: { take: () => ticket },
    attribution: () => ({}), promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST, profile, modelProfile: modelOf(channel), nativeWeb: () => nativeWeb,
    codes: { QUOTA_EXCEEDED_CODE, INVALID_CREDENTIAL_CODE, CONTEXT_WINDOW_EXCEEDED_CODE },
    transport: async (_url, init) => { sent.push(JSON.parse(init.body) as Json); return { status: 200, json: async () => response, ...(options.replayed === true ? { replayed: true } : {}) }; },
  });
  const chunks: StreamChunk[] = [];
  for await (const chunk of adapter.stream(payload as unknown as GenerateOptions)) chunks.push(chunk);
  const last = chunks.at(-1);
  return { sent, chunks, reading: adapter.lastNativeWeb, usage: adapter.lastUsage, failure: last?.type === 'finish' && 'failure' in last.reason ? last.reason.failure : null };
}
function ticketFor(channel: Channel, nativeWeb: NativeWebRequest | null, payload: AssembledModelPayload = payloadOf(channel)): TransmitTicket | null {
  return nativeTicket(payload, nativeWeb === null ? null : openNative(...channel), nativeWeb,
    payload.tools === undefined ? {} : { platformTools: anonymousPlatformTools(), webFunctions: ['webfetch'] }).ticket;
}
const cited = (answer: string, range: { start: number; end: number } | null | undefined): string | null => range ? answer.slice(range.start, range.end) : null;

describe('requests that carry the provider\'s own web tools', () => {
  it.each([
    [OPENAI, ['search'], [{ type: 'web_search' }]],
    [CLAUDE, ['search'], [{ type: 'web_search_20250305', name: 'web_search' }]],
    [CLAUDE, ['read'], [{ type: 'web_fetch_20250910', name: 'web_fetch' }]],
    [CLAUDE, ['search', 'read'], [{ type: 'web_search_20250305', name: 'web_search' }, { type: 'web_fetch_20250910', name: 'web_fetch' }]],
    [GEMINI, ['search', 'read'], [{ google_search: {} }, { url_context: {} }]],
    [DEEPSEEK, ['search'], [{ type: 'deepseek_web_search' }]],
    [DEEPSEEK, ['read'], [{ type: 'deepseek_read_url' }]],
  ] as const)('adds only the tool objects to the ordinary %s request for %j', (channel, abilities, tools) => {
    const ordinary = bodyOf(channel, undefined);
    expect(JSON.stringify(ordinary)).not.toMatch(/web_search|web_fetch|google_search|url_context|deepseek_read_url/u);
    expect(bodyOf(channel, null)).toEqual(ordinary);
    const { include, ...native } = bodyOf(channel, requestOf(channel, ...abilities));
    const { include: before, ...rest } = ordinary;
    expect(native).toEqual({ ...rest, tools });
    expect(include).toEqual(channel === OPENAI ? ['reasoning.encrypted_content', 'web_search_call.action.sources'] : before);
  });

  it('joins AI7\'s own functions where the vendor combines them', () => {
    const tools = [LOOKUP];
    expect((bodyOf(OPENAI, requestOf(OPENAI, 'search'), { tools }).tools as Json[]).map((tool) => tool.type)).toEqual(['function', 'web_search']);
    expect((bodyOf(CLAUDE, requestOf(CLAUDE, 'search', 'read'), { tools }).tools as Json[]).map((tool) => tool.name)).toEqual(['webfetch', 'web_search', 'web_fetch']);
    const gemini = bodyOf(GEMINI, requestOf(GEMINI, 'search'), { tools });
    expect((gemini.tools as Json[]).map((tool) => Object.keys(tool)[0])).toEqual(['functionDeclarations', 'google_search']);
    expect(gemini.toolConfig).toEqual({ includeServerSideToolInvocations: true });
    expect(bodyOf(GEMINI, null, { tools })).not.toHaveProperty('toolConfig');
  });

  it('refuses a model, a gateway or a combination the channel does not declare', () => {
    const undeclared = 'PROVIDER_NATIVE_WEB_UNDECLARED';
    expect(() => bodyOf(['google-gemini', 'gemini-2.5-pro'], requestOf(GEMINI, 'search'))).toThrowError(undeclared);
    expect(() => bodyOf(['opencode-go-gemini', 'gemini-4-argon'], requestOf(GEMINI, 'search'))).toThrowError(undeclared);
    expect(() => bodyOf(CLAUDE, requestOf(DEEPSEEK, 'search'))).toThrowError(undeclared);
    expect(() => bodyOf(OPENAI, { search: null, read: null, searchWithRead: null })).toThrowError(undeclared);
    const invented = requestOf(CLAUDE, 'search');
    expect(() => bodyOf(CLAUDE, { ...invented, search: { ...invented.search!, definition: { type: 'web_search', name: 'web_search' } } })).toThrowError(undeclared);

    const refused = 'PROVIDER_NATIVE_WEB_COMBINATION_REFUSED';
    const search = requestOf(DEEPSEEK, 'search');
    expect(() => bodyOf(DEEPSEEK, search, { tools: [LOOKUP] })).toThrowError(refused);
    expect(() => bodyOf(DEEPSEEK, { ...search, read: requestOf(DEEPSEEK, 'read').read, searchWithRead: 'separate-request' })).toThrowError(refused);
    const structured = { ...modelOf(DEEPSEEK), capabilities: { ...modelOf(DEEPSEEK).capabilities, structuredOutput: 'json-object' as const } };
    expect(() => bodyOf(DEEPSEEK, search, {}, structured)).toThrowError(refused);
    // The streamed dialogue contracts may not use the web.
    expect(() => assembleProviderRequest(PROVIDER_ROUTE_PROFILES[CLAUDE[0]], modelOf(CLAUDE), payloadOf(CLAUDE),
      { attribution: {}, promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST, requestShape: 'editorial-dialogue-sse', nativeWeb: requestOf(CLAUDE, 'search') })).toThrowError('PROVIDER_NATIVE_WEB_STREAM_UNSUPPORTED');
  });

  it('splits a frozen choice into the task\'s request and the steps that travel alone', () => {
    const task = { functionTools: true, structuredOutput: false };
    expect(nativeWebRequests(choiceOf(DEEPSEEK), task)).toMatchObject({ withTask: null, onTheirOwn: [
      { search: { definition: { type: 'deepseek_web_search' } }, read: null }, { search: null, read: { definition: { type: 'deepseek_read_url' } } }] });
    expect(nativeWebRequests(choiceOf(CLAUDE), task)).toMatchObject({ withTask: { searchWithRead: 'same-request' }, onTheirOwn: [] });
    expect(nativeWebRequests(choiceOf(CLAUDE, { search: false, read: false }), task)).toEqual({ withTask: null, onTheirOwn: [] });
    const addresses = Array.from({ length: 11 }, (_, index) => `https://www.gutenberg.org/ebooks/${index + 1}`);
    const read = nativeReadSteps(requestOf(DEEPSEEK, 'read').read!, [...addresses, PAGE, 'http://127.0.0.1/private']);
    expect(read).toEqual({ steps: [addresses.slice(0, 10), addresses.slice(10)], refused: ['http://127.0.0.1/private'] });
  });
});

describe('a request the ticket does not admit', () => {
  const request = requestOf(CLAUDE, 'search');
  it.each([
    ['names no native tool', request, () => ticketFor(CLAUDE, null)],
    ['names another native tool', request, () => ticketFor(CLAUDE, requestOf(CLAUDE, 'search', 'read'))],
    ['was issued for another model', request, () => ticketFor([CLAUDE[0], 'claude-sonnet-5-5'], request)],
    ['names a tool the request does not carry', null, () => ticketFor(CLAUDE, request)],
    ['was issued for another payload', request, () => ticketFor(CLAUDE, request, payloadOf(CLAUDE, { messages: [{ ...ASK, content: [{ type: 'text', text: '另一个合成问题。' }] }] }))],
    ['is a copy of the one the gate issued', request, () => ({ ...ticketFor(CLAUDE, request)! })],
    ['was written by the caller with the right digests', request, () => { const { decision, bindingDigest, payloadDigest } = ticketFor(CLAUDE, request)!; return { decision, bindingDigest, payloadDigest, nativeWebDigest: nativeWebDigest(...CLAUDE, request) }; }],
  ] as ReadonlyArray<[string, NativeWebRequest | null, () => TransmitTicket | null]>)('sends nothing when the ticket %s', async (_name, nativeWeb, issue) => {
    const ticket = issue();
    expect(ticket).not.toBeNull();
    const result = await turn(CLAUDE, nativeWeb, {}, { ticket });
    expect(result.sent).toEqual([]);
    expect(result.failure?.code).toBe(AI7_FAILURE_CODES.TRANSMIT_TICKET_ABSENT);
    expect(result.reading).toBeNull();
  });

  it('reads nothing native from an ordinary request', async () => {
    const result = await turn(CLAUDE, null, { stop_reason: 'end_turn', content: [{ type: 'text', text: '合成回答。' }] });
    expect(result).toMatchObject({ reading: null, failure: null });
    expect(result.sent[0]).not.toHaveProperty('tools');
  });
});

describe('what each provider says its own tools did', () => {
  it('reads OpenAI searches, opened pages, feeds and citations', async () => {
    const answer = '𠮷：合成回答。';
    const { reading, failure } = await turn(OPENAI, requestOf(OPENAI, 'search'), { status: 'completed', output: [
      { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', queries: ['合成查询'], sources: [{ type: 'url', url: PAGE }, { type: 'api', name: 'oai-sports' }, { type: 'url', url: 'http://localhost/secret' }] } },
      { type: 'web_search_call', id: 'ws_2', status: 'completed', action: { type: 'search', query: '无结果', sources: [] } },
      { type: 'web_search_call', id: 'ws_3', status: 'failed', action: { type: 'search', query: '失败' } },
      { type: 'web_search_call', id: 'ws_4', status: 'completed', action: { type: 'open_page', url: OTHER } },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer, annotations: [{ type: 'url_citation', url: PAGE, title: '合成页面', start_index: 2, end_index: 6 }] }] },
    ], usage: { input_tokens: 50, output_tokens: 5 }, tool_usage: { web_search: { num_requests: 2 } } });
    expect(failure).toBeNull();
    expect(reading!.calls.map((call) => [call.action, call.outcome.state])).toEqual([['search', 'succeeded'], ['search', 'empty'], ['search', 'failed'], ['open-page', 'succeeded']]);
    expect(reading!.sources.map((source) => [source.url, source.kind])).toEqual([[PAGE, 'page'], [null, 'provider-feed'], [OTHER, 'page']]);
    expect(cited(answer, reading!.citations[0]!.answer)).toBe('合成回答');
    expect(reading).toMatchObject({ usage: { searches: 2, reads: null, basis: 'provider-reported' }, provenance: { route: OPENAI[0], model: OPENAI[1] }, searchSuggestions: null });
    expect(nativeAbilityState(reading!, 'search')).toBe('partly-failed');
    expect(nativeAbilityState(reading!, 'read')).toBe('not-used');
  });

  it('tells a failed Claude call inside an HTTP 200 from a search that found nothing, and passes on no page text', async () => {
    const { reading, usage, chunks } = await turn(CLAUDE, requestOf(CLAUDE, 'search', 'read'), { stop_reason: 'end_turn', content: [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '合成查询' } },
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: PAGE, title: '合成页面', encrypted_content: 'ENCRYPTED' }] },
      { type: 'server_tool_use', id: 's2', name: 'web_search', input: { query: '无结果' } },
      { type: 'web_search_tool_result', tool_use_id: 's2', content: [] },
      { type: 'server_tool_use', id: 'f1', name: 'web_fetch', input: { url: OTHER } },
      { type: 'web_fetch_tool_result', tool_use_id: 'f1', content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' } },
      { type: 'text', text: '前文。' },
      { type: 'text', text: '合成引文。', citations: [{ type: 'web_search_result_location', url: PAGE, title: '合成页面', cited_text: 'CITED', encrypted_index: 'ENCRYPTED' }] },
    ], usage: { input_tokens: 100, output_tokens: 9, server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } } });
    expect(reading!.calls.map((call) => call.outcome)).toEqual([
      { state: 'succeeded', sources: [{ url: PAGE, title: '合成页面', kind: 'page' }] }, { state: 'empty' }, { state: 'failed', code: 'url_not_accessible' }]);
    expect(cited('前文。合成引文。', reading!.citations[0]!.answer)).toBe('合成引文。');
    expect(JSON.stringify(reading)).not.toMatch(/ENCRYPTED|CITED/u);
    // The searches are counted beside the tokens and never added to them.
    expect(reading!.usage).toEqual({ searches: 2, reads: 1, basis: 'provider-reported' });
    expect(usage).toMatchObject({ inputTokens: 100, outputTokens: 9 });
    expect([nativeAbilityState(reading!, 'search'), nativeAbilityState(reading!, 'read')]).toEqual(['worked', 'failed']);
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } });
  });

  it('holds a paused Claude turn as unfinished and continues it with the content unchanged', async () => {
    const content = [{ type: 'thinking', thinking: '合成', signature: 'SIGNATURE' }, { type: 'text', text: '正在查找。' }, { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '合成查询' } }];
    const request = requestOf(CLAUDE, 'search');
    const { reading, failure, sent } = await turn(CLAUDE, request, { stop_reason: 'pause_turn', content, usage: { input_tokens: 7, output_tokens: 2 } });
    expect(sent).toHaveLength(1);
    expect(failure?.code).toBe(NATIVE_WEB_TURN_PAUSED);
    expect(reading).toMatchObject({ turn: 'paused', calls: [{ id: 's1', outcome: { state: 'pending' } }] });
    expect(nativeAbilityState(reading!, 'search')).toBe('unfinished');
    const next = bodyOf(CLAUDE, request, { messages: [ASK, reading!.continuation!] });
    expect((next.messages as Json[]).at(-1)).toEqual({ role: 'assistant', content });
    expect(next.tools).toEqual(sent[0]!.tools);
  });

  it('waits for AI7\'s functions when Claude calls both, and reads the late result under the same id', async () => {
    const request = requestOf(CLAUDE, 'search');
    const asked = await turn(CLAUDE, request, { stop_reason: 'tool_use', content: [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '合成查询' } }, { type: 'tool_use', id: 't1', name: 'webfetch', input: {} }] }, { tools: [LOOKUP] });
    expect(asked.reading).toMatchObject({ turn: 'awaiting-functions', continuation: null, calls: [{ id: 's1', outcome: { state: 'pending' } }] });
    expect(asked.chunks.at(-1)).toMatchObject({ reason: { kind: 'tool-calls' }, replayState: { items: [{ type: 'server_tool_use', id: 's1' }, { type: 'tool_use', id: 't1' }] } });
    const later = await turn(CLAUDE, request, { stop_reason: 'end_turn', content: [{ type: 'web_search_tool_result', tool_use_id: 's1', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } }, { type: 'text', text: '合成。' }] }, { tools: [LOOKUP] });
    expect(later.reading).toMatchObject({ turn: 'complete', calls: [{ id: 's1', queries: [], outcome: { state: 'failed', code: 'max_uses_exceeded' } }] });
    // A call left without its result in a finished turn never ran to its end.
    const dropped = await turn(CLAUDE, request, { stop_reason: 'end_turn', content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }, { type: 'text', text: '合成。' }] });
    expect(dropped.reading!.calls[0]!.outcome).toEqual({ state: 'failed', code: 'unfinished' });
  });
});

describe('Gemini grounding', () => {
  const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/synthetic';
  const grounded = (extra: Json = {}): Json => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '思考', thought: true }, { text: '前文。' }, { text: '😀合成回答。' }] },
    groundingMetadata: { webSearchQueries: ['合成查询'], groundingChunks: [{ web: { uri: redirect, title: 'gutenberg.org' } }],
      groundingSupports: [{ segment: { partIndex: 2, startIndex: 4, endIndex: 16, text: '合成回答' }, groundingChunkIndices: [0] }, { segment: { partIndex: 2, startIndex: 5, endIndex: 9, text: '合成' }, groundingChunkIndices: [0, 7] }], ...extra },
    urlContextMetadata: { urlMetadata: [{ retrievedUrl: PAGE, urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' }, { retrievedUrl: OTHER, urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_PAYWALL' }] } }],
  usageMetadata: { promptTokenCount: 10, toolUsePromptTokenCount: 30, candidatesTokenCount: 4, totalTokenCount: 44 } });

  it('places byte-counted citations, keeps the redirects as redirects and requires the search suggestions', async () => {
    const request = requestOf(GEMINI, 'search', 'read');
    const { reading, usage } = await turn(GEMINI, request, grounded({ searchEntryPoint: { renderedContent: '<div>合成建议</div>' } }));
    expect(reading!.calls.map((call) => [call.ability, call.address, call.outcome])).toEqual([
      ['search', null, { state: 'succeeded', sources: null }],
      ['read', PAGE, { state: 'succeeded', sources: [{ url: PAGE, title: expect.any(String) as string, kind: 'page' }] }],
      ['read', OTHER, { state: 'failed', code: 'URL_RETRIEVAL_STATUS_PAYWALL' }]]);
    expect(reading!.sources.map((source) => [source.url, source.kind])).toEqual([[PAGE, 'page'], [redirect, 'provider-redirect']]);
    // The second range cuts a character in half, so it keeps its source and claims no place in the answer.
    expect(reading!.citations.map((citation) => cited('前文。😀合成回答。', citation.answer))).toEqual(['合成回答', null]);
    expect(reading!.searchSuggestions).toEqual({ state: 'provided', html: '<div>合成建议</div>' });
    expect(usage).toMatchObject({ inputTokens: 40, outputTokens: 4 });
    expect(reading!.usage).toEqual({ searches: null, reads: null, basis: 'not-reported' });
    expect((await turn(GEMINI, request, grounded())).reading!.searchSuggestions).toEqual({ state: 'missing' });
  });

  it('claims no search for an ungrounded answer and returns the server-side calls beside a function call', async () => {
    const request = requestOf(GEMINI, 'search');
    const plain = await turn(GEMINI, request, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '合成。' }] } }] });
    expect(plain.reading).toMatchObject({ calls: [], sources: [], searchSuggestions: null });
    expect(nativeAbilityState(plain.reading!, 'search')).toBe('not-used');
    const parts = [{ toolCall: { toolType: 'GOOGLE_SEARCH_WEB', id: 'g1', args: { queries: ['合成查询'] } }, thoughtSignature: 'S1' }, { toolResponse: { toolType: 'GOOGLE_SEARCH_WEB', id: 'g1', response: { search_suggestions: '<div>建议</div>' } }, thoughtSignature: 'S2' },
      { functionCall: { id: 'c1', name: 'webfetch', args: {} }, thoughtSignature: 'S3' }];
    const mixed = await turn(GEMINI, request, { candidates: [{ finishReason: 'STOP', content: { parts } }] }, { tools: [LOOKUP] });
    expect(mixed.reading).toMatchObject({ calls: [{ id: 'g1', queries: ['合成查询'], outcome: { state: 'succeeded', sources: null } }], searchSuggestions: { state: 'provided' } });
    expect(mixed.chunks.at(-1)).toMatchObject({ reason: { kind: 'tool-calls' }, replayState: { items: parts } });
  });
});

describe('DeepSeek steps of their own', () => {
  const message = (calls: Json[], extra: Json = {}): Json => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '合成回答。', server_tool_calls: [{ calls }], ...extra } }],
    usage: { prompt_tokens: 20, completion_tokens: 3, server_tool_use: { tool_search: 2, tool_fetch: 0 } } });

  it('reads search and page results with their own failures', async () => {
    const searched = await turn(DEEPSEEK, requestOf(DEEPSEEK, 'search'), message([
      { id: 'd1', type: 'deepseek_web_search', action: { type: 'search', queries: ['合成查询'] }, status: 'completed', sources: [{ url: PAGE, title: '合成页面' }], signature: 'SIGNATURE' },
      { id: 'd2', type: 'deepseek_web_search', action: { type: 'search', queries: ['无结果'] }, status: 'completed', sources: [] },
    ], { annotations: [{ type: 'url_citation', url_citation: { url: PAGE, title: '合成页面', start_index: 0, end_index: 5 } }] }));
    expect(searched.reading).toMatchObject({ calls: [{ id: 'd1', outcome: { state: 'succeeded' } }, { id: 'd2', outcome: { state: 'empty' } }], usage: { searches: 2, reads: 0, basis: 'provider-reported' },
      citations: [{ source: { url: PAGE }, answer: { start: 0, end: 5 } }] });
    expect(JSON.stringify(searched.reading)).not.toContain('SIGNATURE');
    const read = await turn(DEEPSEEK, requestOf(DEEPSEEK, 'read'), message([{ id: 'd3', type: 'deepseek_read_url', action: { type: 'read_link', url: OTHER }, status: 'failed', error: { code: 'fetch failed: 私密内容' } }]));
    expect(read.reading!.calls).toEqual([{ id: 'd3', ability: 'read', action: 'read', queries: [], address: OTHER, outcome: { state: 'failed', code: 'unspecified' } }]);
    expect(nativeAbilityState(read.reading!, 'read')).toBe('failed');
  });

  it('keeps the billed usage of a generation that broke off inside an HTTP 200', async () => {
    const broken = await turn(DEEPSEEK, requestOf(DEEPSEEK, 'search'), { error: { message: '合成', code: 'server_error' }, usage: { prompt_tokens: 20, completion_tokens: 3 } });
    expect(broken.failure).toMatchObject({ code: AI7_FAILURE_CODES.PROVIDER_ERROR });
    expect(broken.usage).toMatchObject({ inputTokens: 20, outputTokens: 3 });
    expect(broken.reading!.calls).toEqual([]);
  });

  it('counts no search for a replayed recording', async () => {
    const replayed = await turn(DEEPSEEK, requestOf(DEEPSEEK, 'search'), message([]), { replayed: true });
    expect(replayed.reading!.usage).toMatchObject({ searches: 0, reads: 0 });
  });
});
