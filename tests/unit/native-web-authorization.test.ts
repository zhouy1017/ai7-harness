import { describe, expect, it } from 'vitest';
import { CONTEXT_WINDOW_EXCEEDED_CODE, INVALID_CREDENTIAL_CODE, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import { sha256Hex } from '../../src/service/analysis/canonical.js';
import { BASELINE_PROMPT_CONTRACT_DIGEST } from '../../src/service/analysis/contract.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { CredentialBroker } from '../../src/service/provider/credential-broker.js';
import { DeepSeekOpenAiCompatibleAdapter, NATIVE_WEB_TURN_PAUSED, PROVIDER_ROUTE_PROFILES } from '../../src/service/provider/deepseek-adapter.js';
import { EgressTicketBook, NativeWebAuthority, assistantToolCallDigest, evaluateEgress, evaluateSearchServiceCall, payloadDigest, redeemNativeWebTicket, toolResultKey,
  type EgressAttemptScope, type EgressBindingFacts, type EgressDecision, type RemoteExecutionRoute, type TransmitTicket } from '../../src/service/provider/egress-gate.js';
import { modelProfileFor } from '../../src/service/provider/model-profile.js';
import { NATIVE_WEB_CONTINUATION_LIMIT, nativeWebTerms } from '../../src/service/provider/native-web-rule.js';
import { nativeWebDigest, nativeWebRequests, type NativeWebRequest } from '../../src/service/provider/native-web.js';
import type { AssembledMessage, AssembledModelPayload } from '../../src/service/provider/payload.js';
import { PLATFORM_TOOL_SCHEMAS } from '../../src/service/provider/platform-tools.js';
import type { ModelUsage } from '../../src/service/provider/response-normalization.js';
import { chooseWebAccess, nativeWebOf, webFunctionsOf } from '../../src/service/provider/web-access.js';
import { installNodeNetworkDenial } from '../../src/shared/network-denial.js';
import { NATIVE_BINDING_DIGEST, NATIVE_KIND, nativeBinding, nativeChoice, nativeScope, nativeTicket, openNative } from '../support/native-web.js';
import { anonymousPlatformTools } from '../support/platform-tools.js';

/**
 * Who may send the provider's own web tools (ADR 0110 §6, #1771 W2b1), through the real gate and the real adapter. Rules,
 * requests and replies are synthetic; no shipped policy admits a native tool and no provider is called.
 */

installNodeNetworkDenial();

type Channel = readonly [RemoteExecutionRoute, string];
type Json = Record<string, unknown>;
const CLAUDE = ['anthropic-claude', 'claude-opus-5-5'] as const;
const OPENAI = ['openai-platform', 'gpt-6.2-sol'] as const;
const DEEPSEEK = ['deepseek-open-platform', 'deepseek-flash'] as const;
const PAGE = 'https://www.gutenberg.org/ebooks/1';

const ask = (text = '合成问题。'): AssembledMessage => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } });
const payloadOf = ([provider, model]: Channel, extra: Partial<AssembledModelPayload> = {}): AssembledModelPayload => ({ provider, model, system: '合成系统提示。', messages: [ask()], ...extra });
const toolsOf = (...names: string[]) => PLATFORM_TOOL_SCHEMAS.filter((schema) => names.includes(schema.name)).map((schema) => structuredClone(schema));
const requestOf = (channel: Channel, ...abilities: ReadonlyArray<'search' | 'read'>): NativeWebRequest => {
  const { withTask, onTheirOwn } = nativeWebRequests(nativeChoice(...channel, { search: abilities.includes('search'), read: abilities.includes('read') }), { functionTools: false, structuredOutput: false });
  return withTask ?? onTheirOwn[0]!;
};
const outcome = (decision: EgressDecision): string => decision.decision === 'refuse' ? decision.reason : decision.decision;

describe('opening the authority', () => {
  const opened = (options: Parameters<typeof openNative>[2], channel: Channel = CLAUDE) => () => openNative(...channel, options);

  it('opens for the rule, kind, route and model that name native web, and for nothing a shipped policy holds', () => {
    expect(opened({})()).toBeInstanceOf(NativeWebAuthority);
    const shipped = (['ordinary-production', 'developer-live'] as const).flatMap((scope) => resolveSourceCheckoutLaunchPolicySync('', scope,
      scope === 'ordinary-production' ? { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0]!, credentialReference: 'c8c4e0f8-27dd-45ad-8c60-580a5d58b799' } : null).providerProcessing.admittedRules ?? []);
    expect(shipped.some((rule) => rule.webSearchToolAllowed && rule.platformTools !== null)).toBe(true);
    for (const rule of shipped) for (const taskKind of rule.taskKinds) {
      expect(nativeWebTerms(rule, taskKind)).toBeNull();
      expect(() => NativeWebAuthority.open({ rule, taskKind, choice: nativeChoice(...DEEPSEEK), onPausedUsage: () => undefined }, nativeBinding(rule.route, rule.model), nativeScope())).toThrowError('NATIVE_WEB_NOT_ADMITTED');
    }
  });

  const block = { taskKinds: [NATIVE_KIND], search: true, read: true, continuations: 2 };
  const current = () => true;
  it.each<[string, Parameters<typeof openNative>[2]]>([
    ['the rule has no native block', { rule: { nativeWeb: undefined } }],
    ['the rule does not permit the web', { rule: { webSearchToolAllowed: false } }],
    ['the rule names no platform tools', { rule: { platformTools: null } }],
    ['another kind of the same rule asks', { taskKind: 'editorial-review/synthetic-local' }],
    ['the block names a kind the rule does not list', { rule: { taskKinds: ['editorial-review/synthetic-local'] } }],
    ['the rule turns the web off for this kind', { rule: { taskKindOverrides: { [NATIVE_KIND]: { webSearch: false } } } }],
    ['the block is true instead of terms', { rule: { nativeWeb: true } }],
    ['the block states a flag that is not a boolean', { rule: { nativeWeb: { ...block, search: 'yes' } } }],
    ['the block has no bound on continuations', { rule: { nativeWeb: { ...block, continuations: undefined } } }],
    ['the bound on continuations is above the limit', { rule: { nativeWeb: { ...block, continuations: NATIVE_WEB_CONTINUATION_LIMIT + 1 } } }],
    ['the rule is for another model', { rule: { model: 'claude-sonnet-5-5' } }],
    ['the rule is for another route', { rule: { route: 'openai-platform' } }],
    ['the plan permits no web', { choice: nativeChoice(...CLAUDE, { search: false, read: false }) }],
    ['the plan reads where the rule only searches', { rule: { nativeWeb: { ...block, read: false } } }],
    ['the frozen tool is not the one the channel declares', { choice: { ...nativeChoice(...CLAUDE), search: { source: 'model-native', tool: { ...nativeWebOf(...CLAUDE).search!, definition: { type: 'web_search_20250305', name: 'web_search', user_location: {} } } } } }],
    ['the scope is development-ci', { binding: nativeBinding(...CLAUDE, { policy: { operationalScope: 'development-ci', providerProcessingVersion: 'v1', liveTransmissionAllowed: false, authorizedLiveTransmissionCount: 0 } }) }],
    ['the binding is a learning pass', { binding: nativeBinding(...CLAUDE, { learningCurationScope: { messageDigest: 'd'.repeat(64), current } }) }],
    ['the binding is a book-less dialogue', { binding: nativeBinding(...CLAUDE, { globalAgentScope: { payloadCurrent: current } as never }) }],
    ['the binding extracts claims from the manuscript', { binding: nativeBinding(...CLAUDE, { factualClaimScope: { stage: 'claim-extraction', current } }) }],
  ])('refuses when %s', (_name, options) => { expect(opened(options)).toThrowError('NATIVE_WEB_NOT_ADMITTED'); });

  it('refuses a gateway that declares nothing, even with its vendor\'s frozen tool', () => {
    expect(opened({ choice: nativeChoice('google-gemini', 'gemini-4-argon') }, ['opencode-go-gemini', 'gemini-4-argon'])).toThrowError('NATIVE_WEB_NOT_ADMITTED');
  });
});

describe('one request', () => {
  it('leaves a request without native tools exactly as it was decided before', () => {
    const payload = payloadOf(CLAUDE);
    const before = { decision: 'transmit-remote', payloadDigest: payloadDigest(payload), ticket: { decision: 'transmit-remote', bindingDigest: NATIVE_BINDING_DIGEST, payloadDigest: payloadDigest(payload) } };
    expect(evaluateEgress(payload, nativeBinding(...CLAUDE), nativeScope())).toStrictEqual(before);
    expect(evaluateEgress(payload, nativeBinding(...CLAUDE), nativeScope(), null)).toStrictEqual(before);
  });

  it('binds the tools and the payload into one ticket that redeems once', () => {
    const request = requestOf(CLAUDE, 'search');
    const { decision, ticket } = nativeTicket(payloadOf(CLAUDE), openNative(...CLAUDE), request);
    expect(ticket).toEqual({ decision: 'transmit-remote', bindingDigest: NATIVE_BINDING_DIGEST, nativeWebDigest: nativeWebDigest(...CLAUDE, request), payloadDigest: payloadDigest(payloadOf(CLAUDE), nativeWebDigest(...CLAUDE, request)) });
    expect(decision).toMatchObject({ payloadDigest: ticket!.payloadDigest });
    expect(ticket!.payloadDigest).not.toBe(payloadDigest(payloadOf(CLAUDE)));
    expect(redeemNativeWebTicket(ticket!, payloadOf(CLAUDE), request)).toMatchObject({ continued: 0 });
    expect(redeemNativeWebTicket(ticket!, payloadOf(CLAUDE), request)).toBeNull();
  });

  it('spends a ticket on a refused redemption, and voids one a later decision overtook or whose binding ended', () => {
    const request = requestOf(CLAUDE, 'search');
    const wrong = nativeTicket(payloadOf(CLAUDE), openNative(...CLAUDE), request).ticket!;
    expect(redeemNativeWebTicket(wrong, payloadOf(CLAUDE), requestOf(CLAUDE, 'search', 'read'))).toBeNull();
    expect(redeemNativeWebTicket(wrong, payloadOf(CLAUDE), request)).toBeNull();
    const authority = openNative(...CLAUDE);
    const first = nativeTicket(payloadOf(CLAUDE), authority, request).ticket!;
    const second = nativeTicket(payloadOf(CLAUDE), authority, request).ticket!;
    expect(redeemNativeWebTicket(first, payloadOf(CLAUDE), request)).toBeNull();
    expect(redeemNativeWebTicket(second, payloadOf(CLAUDE), request)).not.toBeNull();
    let current: string | null = NATIVE_BINDING_DIGEST;
    const scope = nativeScope({ currentBindingDigest: () => current });
    const ended = nativeTicket(payloadOf(CLAUDE), openNative(...CLAUDE, { scope }), request, {}, scope).ticket!;
    current = null;
    expect(redeemNativeWebTicket(ended, payloadOf(CLAUDE), request)).toBeNull();
  });

  it('refuses tools, authorities and states outside the admission', () => {
    const search = requestOf(CLAUDE, 'search');
    const searchOnly = openNative(...CLAUDE, { choice: nativeChoice(...CLAUDE, { search: true, read: false }) });
    const decide = (authority: NativeWebAuthority, request: NativeWebRequest, facts: Partial<EgressBindingFacts> = {}, scope = nativeScope()) =>
      outcome(nativeTicket(payloadOf(CLAUDE), authority, request, facts, scope).decision);
    expect(decide(searchOnly, search)).toBe('transmit-remote');
    expect(decide(searchOnly, requestOf(CLAUDE, 'search', 'read'))).toBe('native-web-not-admitted');
    expect(decide(searchOnly, { search: null, read: null, searchWithRead: null })).toBe('native-web-not-admitted');
    expect(decide(searchOnly, { ...search, search: { ...search.search!, definition: { type: 'web_search_20260318', name: 'web_search' } } })).toBe('native-web-not-admitted');
    expect(decide({} as NativeWebAuthority, search)).toBe('native-web-not-admitted');
    expect(decide(openNative(...OPENAI), search)).toBe('native-web-not-admitted');
    expect(decide(searchOnly, search, { learningCurationScope: { messageDigest: 'd'.repeat(64), current: () => true } })).toBe('native-web-not-admitted');
    expect(decide(searchOnly, search, { bindingDigest: 'e'.repeat(64) }, nativeScope({ currentBindingDigest: () => 'e'.repeat(64) }))).toBe('native-web-not-admitted');
    expect(decide(searchOnly, search, {}, nativeScope({ currentBindingDigest: () => null }))).toBe('binding-stale');
    expect(decide(searchOnly, search, {}, nativeScope({ breakerState: () => 'tripped' }))).toBe('circuit-breaker-tripped');
    expect(decide(searchOnly, search, {}, nativeScope({ ceilingState: () => 'not-applicable' }))).toBe('run-budget-ceiling-unset');
    expect(decide(searchOnly, search, {}, nativeScope({ ceilingState: () => 'reached' }))).toBe('run-budget-ceiling-reached');
  });

  it('gives DeepSeek\'s two tools a request each, and neither one beside a function', () => {
    const authority = openNative(...DEEPSEEK);
    const { withTask, onTheirOwn } = nativeWebRequests(nativeChoice(...DEEPSEEK), { functionTools: true, structuredOutput: false });
    expect([withTask, onTheirOwn.length]).toEqual([null, 2]);
    for (const request of onTheirOwn) expect(outcome(nativeTicket(payloadOf(DEEPSEEK), authority, request).decision)).toBe('transmit-remote');
    const [search, read] = onTheirOwn;
    // The caller's own statement that they combine is not read: the channel's is.
    expect(outcome(nativeTicket(payloadOf(DEEPSEEK), authority, { search: search!.search, read: read!.read, searchWithRead: 'same-request' }).decision)).toBe('native-web-not-admitted');
    expect(outcome(nativeTicket(payloadOf(DEEPSEEK, { tools: toolsOf('webfetch') }), authority, search!, { platformTools: anonymousPlatformTools(), webFunctions: ['webfetch'] }).decision)).toBe('native-web-not-admitted');
  });

  it('offers only the functions the model lacks, and reaches no saved service beside a native search', () => {
    const openai = nativeChoice(...OPENAI);
    expect(webFunctionsOf(openai)).toEqual(['webfetch']);
    expect(webFunctionsOf(nativeChoice(...CLAUDE))).toEqual([]);
    const none = { search: null, read: null, searchWithRead: null };
    expect(webFunctionsOf(chooseWebAccess({ permission: { search: true, read: true }, native: none, settings: { connections: [{ backendId: 'search-tinyfish', selected: true, credentialOperationState: 'ready', credentialReference: 'x' } as never], alwaysUseSelected: false } }))).toEqual(['webfetch', 'websearch']);

    const facts: Partial<EgressBindingFacts> = { platformTools: anonymousPlatformTools(), webFunctions: webFunctionsOf(openai) };
    const decide = (names: string[], extra = facts) => outcome(nativeTicket(payloadOf(OPENAI, { tools: toolsOf(...names) }), openNative(...OPENAI), requestOf(OPENAI, 'search'), extra).decision);
    expect(decide(['webfetch'])).toBe('transmit-remote');
    expect(decide(['webfetch', 'websearch'])).toBe('tools-present');
    expect(decide(['webfetch'], { webFunctions: ['webfetch'] })).toBe('tools-present');
    // An earlier plan names no subset and keeps both functions.
    expect(decide(['webfetch', 'websearch'], { platformTools: anonymousPlatformTools() })).toBe('transmit-remote');

    const binding = nativeBinding(...OPENAI, facts);
    const book = EgressTicketBook.open(binding, nativeScope());
    const call = { arguments: { tool: 'websearch', query: '合成查询' } as const };
    expect(evaluateSearchServiceCall(call, binding, nativeScope(), book)).toMatchObject({ reason: 'platform-tools-not-named' });
    const { webFunctions: _narrowed, ...before } = binding;
    expect(evaluateSearchServiceCall(call, before, nativeScope(), book).decision).toBe('call-search-service');
  });
});

/** Synthetic Claude replies of one turn: a search left waiting, its result with another search waiting, and the answer. */
const FIRST: Json[] = [{ type: 'thinking', thinking: '合成', signature: 'S1' }, { type: 'text', text: '先查。' }, { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '合成查询一' } }];
const SECOND: Json[] = [{ type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: PAGE, title: '合成页面', encrypted_content: 'ENCRYPTED' }] },
  { type: 'text', text: '再查。' }, { type: 'server_tool_use', id: 's2', name: 'web_search', input: { query: '合成查询二' } }];
const LAST: Json[] = [{ type: 'web_search_tool_result', tool_use_id: 's2', content: [] },
  { type: 'text', text: '合成结论。', citations: [{ type: 'web_search_result_location', url: PAGE, title: '合成页面', cited_text: 'CITED' }] }];
const reply = (stop_reason: string, content: Json[], input = 10): Json => ({ stop_reason, content, usage: { input_tokens: input, output_tokens: 1 } });
const paused = (content: Json[], input?: number) => reply('pause_turn', content, input);

/** Claude's paused answer as the message the next request carries. */
const tail = (items: Json[]): AssembledMessage => ({ role: 'assistant', content: items.flatMap((item) => item.type === 'text' ? [{ type: 'text' as const, text: item.text as string }] : []),
  source: { kind: 'model', provider: CLAUDE[0], model: CLAUDE[1], replayState: { family: 'anthropic-messages', items } } });

interface TurnOptions {
  continuations?: number; ceiling?: number; owner?: boolean; insists?: boolean; credentialLost?: boolean; payload?: AssembledModelPayload; facts?: Partial<EgressBindingFacts>;
  alter?: (payload: AssembledModelPayload) => AssembledModelPayload;
}

/** One turn as the execution owner runs it: every request, the first and each continuation, passes the same real gate. */
async function run(replies: Array<Json | Error>, options: TurnOptions = {}) {
  const used: Array<ModelUsage | null> = [];
  const scope = nativeScope({ ceilingState: () => used.reduce((sum, usage) => sum + (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0), 0) >= (options.ceiling ?? Infinity) ? 'reached' : 'within' });
  const authority = openNative(...CLAUDE, { scope, onPausedUsage: (usage) => used.push(usage),
    rule: { nativeWeb: { taskKinds: [NATIVE_KIND], search: true, read: true, continuations: options.continuations ?? 2 } } });
  const request = requestOf(CLAUDE, 'search');
  const decisions: EgressDecision[] = [];
  const asked: AssembledModelPayload[] = [];
  const sent: Json[] = [];
  let ticket: TransmitTicket | null = null;
  const decide = (payload: AssembledModelPayload): boolean => {
    asked.push(payload);
    const result = nativeTicket(payload, authority, request, options.facts, scope);
    decisions.push(result.decision);
    ticket = result.ticket;
    return ticket !== null;
  };
  const adapter = new DeepSeekOpenAiCompatibleAdapter({
    broker: new CredentialBroker({ resolve: async () => { if (options.credentialLost === true && sent.length > 0) throw new Error('CREDENTIAL_GONE'); return 'placeholder-not-a-credential'; } }),
    slotBinding: { bindingDigest: NATIVE_BINDING_DIGEST, modelRole: 'Main Editorial Role', slot: PROVIDER_ROUTE_PROFILES[CLAUDE[0]].credentialSlot, credentialReference: 'c8c4e0f8-27dd-45ad-8c60-580a5d58b799' },
    tickets: { take: () => { const taken = ticket; ticket = null; return taken; } },
    attribution: () => ({}), promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST, profile: PROVIDER_ROUTE_PROFILES[CLAUDE[0]], modelProfile: modelProfileFor(...CLAUDE)!, nativeWeb: () => request,
    ...(options.owner === false ? {} : { continueNativeWeb: (payload: AssembledModelPayload) => decide(options.alter?.(payload) ?? payload) || options.insists === true }),
    codes: { QUOTA_EXCEEDED_CODE, INVALID_CREDENTIAL_CODE, CONTEXT_WINDOW_EXCEEDED_CODE },
    transport: async (_url, init) => {
      sent.push(JSON.parse(init.body) as Json);
      const answer = replies[sent.length - 1];
      if (answer === undefined || answer instanceof Error) throw answer ?? new Error('UNEXPECTED_REQUEST');
      return { status: 200, json: async () => answer };
    },
  });
  const payload = options.payload ?? payloadOf(CLAUDE);
  expect(decide(payload)).toBe(true);
  const chunks: StreamChunk[] = [];
  for await (const chunk of adapter.stream(payload as unknown as GenerateOptions)) chunks.push(chunk);
  const finish = chunks.at(-1);
  return { adapter, authority, request, scope, sent, asked, used, decisions, chunks,
    failure: finish?.type === 'finish' && 'failure' in finish.reason ? finish.reason.failure.code : null,
    text: chunks.flatMap((chunk) => chunk.type === 'text-delta' ? [chunk.text] : []).join('') };
}

describe('a turn Claude pauses', () => {
  it('continues in order under a new decision each time, and returns the turn once, whole and fully counted', async () => {
    const turn = await run([paused(FIRST, 100), paused(SECOND, 20), reply('end_turn', LAST, 3)]);
    const messages = (index: number) => turn.sent[index]!.messages as Json[];
    expect(turn.sent).toHaveLength(3);
    expect(messages(1)).toEqual([...messages(0), { role: 'assistant', content: FIRST }]);
    expect(messages(2)).toEqual([...messages(1), { role: 'assistant', content: SECOND }]);
    for (const body of turn.sent) expect({ ...body, messages: null }).toEqual({ ...turn.sent[0], messages: null });
    expect(turn.decisions.map(outcome)).toEqual(['transmit-remote', 'transmit-remote', 'transmit-remote']);
    expect(new Set(turn.decisions.map((decision) => decision.decision === 'transmit-remote' ? decision.payloadDigest : null)).size).toBe(3);

    expect(turn.failure).toBeNull();
    expect(turn.text).toBe('先查。再查。合成结论。');
    expect(turn.used).toEqual([{ inputTokens: 100, outputTokens: 1 }, { inputTokens: 20, outputTokens: 1 }]);
    expect(turn.chunks.filter((chunk) => chunk.type === 'usage')).toEqual([{ type: 'usage', usage: { inputTokens: 123, outputTokens: 3 } }]);
    expect(turn.adapter.lastUsage).toEqual({ inputTokens: 123, outputTokens: 3 });
    expect(turn.adapter.lastCanonicalResult).toMatchObject({ kind: 'answer', usage: { inputTokens: 3, outputTokens: 1 } });
    const reading = turn.adapter.lastNativeWeb!;
    expect(reading).toMatchObject({ turn: 'complete', continuation: null });
    expect(reading.calls.map((call) => [call.id, call.queries[0], call.outcome.state])).toEqual([['s1', '合成查询一', 'succeeded'], ['s2', '合成查询二', 'empty']]);
    expect(turn.text.slice(reading.citations[0]!.answer!.start, reading.citations[0]!.answer!.end)).toBe('合成结论。');
  });

  it('stays unfinished after one request when nobody decides on a continuation', async () => {
    const turn = await run([paused(FIRST)], { owner: false });
    expect([turn.sent.length, turn.failure]).toEqual([1, NATIVE_WEB_TURN_PAUSED]);
  });

  it('stops at the rule\'s bound and at a ceiling the paused requests reached', async () => {
    const bounded = await run([paused(FIRST), paused(SECOND), reply('end_turn', LAST)], { continuations: 1 });
    expect([bounded.sent.length, bounded.failure]).toEqual([2, NATIVE_WEB_TURN_PAUSED]);
    expect(outcome(bounded.decisions.at(-1)!)).toBe('native-web-continuation-limit');
    expect(bounded.adapter.lastUsage).toEqual({ inputTokens: 20, outputTokens: 2 });
    expect((await run([paused(FIRST)], { continuations: 0 })).sent).toHaveLength(1);
    // Nothing but the first request's own usage reaches this ceiling.
    const spent = await run([paused(FIRST, 100)], { ceiling: 101 });
    expect([spent.sent.length, spent.failure]).toEqual([1, NATIVE_WEB_TURN_PAUSED]);
    expect(outcome(spent.decisions.at(-1)!)).toBe('run-budget-ceiling-reached');
  });

  it('never resends a continuation whose outcome is unknown, and keeps the paused usage', async () => {
    const turn = await run([paused(FIRST, 100), new Error('socket closed')]);
    expect([turn.sent.length, turn.failure]).toEqual([2, 'AI7_OUTCOME_UNKNOWN']);
    expect(turn.adapter.lastUsage).toEqual({ inputTokens: 100, outputTokens: 1 });
    expect(turn.adapter.lastRequestNotSent).toBe(false);
    // The lost continuation was consumed: the very same payload is refused now.
    expect(outcome(nativeTicket(turn.asked.at(-1)!, turn.authority, turn.request, {}, turn.scope).decision)).toBe('native-web-continuation-invalid');
  });

  it('sends nothing for a continuation that is not the one decided, or not decidable', async () => {
    const other = await run([paused(FIRST)], { alter: (payload) => ({ ...payload, messages: [payload.messages[0]!, { ...payload.messages[1]!, content: [{ type: 'text', text: '改写。' }] }] }) });
    expect([other.sent.length, other.failure]).toEqual([1, NATIVE_WEB_TURN_PAUSED]);
    // An owner that says yes without a ticket sends nothing either, and the request that was sent stays reported and counted.
    const insisted = await run([paused(FIRST, 100)], { continuations: 0, insists: true });
    expect([insisted.sent.length, insisted.failure]).toEqual([1, 'AI7_TRANSMIT_TICKET_ABSENT']);
    const lost = await run([paused(FIRST, 100)], { credentialLost: true });
    expect([lost.sent.length, lost.decisions.map(outcome)]).toEqual([1, ['transmit-remote', 'transmit-remote']]);
    expect(lost.failure).not.toBeNull();
    for (const { adapter } of [insisted, lost]) expect([adapter.lastRequestNotSent, adapter.lastUsage]).toEqual([false, { inputTokens: 100, outputTokens: 1 }]);
    for (const content of [[], [...FIRST, { type: 'tool_use', id: 't1', name: 'webfetch', input: {} }]]) {
      const turn = await run([paused(content)]);
      expect([turn.sent.length, turn.decisions.length, turn.failure]).toEqual([1, 1, NATIVE_WEB_TURN_PAUSED]);
    }
  });

  it('hands a function call after a pause back with the whole turn, and admits that history with its result', async () => {
    const facts: Partial<EgressBindingFacts> = { platformTools: anonymousPlatformTools(), webFunctions: ['webfetch'] };
    const payload = payloadOf(CLAUDE, { tools: toolsOf('webfetch') });
    const call: Json[] = [SECOND[0]!, { type: 'tool_use', id: 't1', name: 'webfetch', input: { url: PAGE } }];
    const turn = await run([paused(FIRST), reply('tool_use', call)], { facts, payload });
    const replayState = { family: 'anthropic-messages', items: [...FIRST, ...call] };
    expect(turn.chunks.at(-1)).toMatchObject({ reason: { kind: 'tool-calls' }, replayState });

    const content = turn.chunks.flatMap((chunk) => chunk.type === 'block-end' ? [chunk.block] : []) as unknown as AssembledMessage['content'];
    const page = '合成网页。';
    const history: AssembledModelPayload = { ...payload, messages: [ask(), { role: 'assistant', content, source: { kind: 'model', provider: CLAUDE[0], model: CLAUDE[1], replayState } },
      { role: 'user', content: [{ type: 'tool-result', toolCallId: 't1', content: [{ type: 'text', text: page }] }], source: { kind: 'tool', callId: 't1' } }] };
    const decide = (retained: string) => {
      const scope: EgressAttemptScope = nativeScope({ acceptedToolCallDigests: new Set([assistantToolCallDigest(content, replayState)]),
        admittedToolResults: new Map([[toolResultKey('t1', 'webfetch'), { callId: 't1', tool: 'webfetch' as const, sourceUrl: null, sha256: sha256Hex(retained), byteCount: Buffer.byteLength(retained) }]]) });
      return outcome(nativeTicket(history, turn.authority, turn.request, facts, scope).decision);
    };
    expect(decide('另一份网页。')).not.toBe('transmit-remote');
    expect(decide(page)).toBe('transmit-remote');
  });
});

describe('a continuation the gate did not record', () => {
  const request = requestOf(CLAUDE, 'search');
  const invalid = 'native-web-continuation-invalid';
  /** A genuine pause on the gate alone: decide, redeem, pause. */
  const pauseOf = (authority = openNative(...CLAUDE), payload = payloadOf(CLAUDE), items = FIRST) => {
    const turn = redeemNativeWebTicket(nativeTicket(payload, authority, request).ticket!, payload, request)!;
    return { authority, turn, next: turn.pause(tail(items), null) };
  };
  const decide = (payload: AssembledModelPayload, authority: NativeWebAuthority, native = request, scope = nativeScope(), facts: Partial<EgressBindingFacts> = {}) =>
    outcome(nativeTicket(payload, authority, native, facts, scope).decision);

  it('is refused with no pause, in another attempt, after a newer request, and the second time', () => {
    const invented = { ...payloadOf(CLAUDE), messages: [ask(), tail(FIRST)] };
    // An accepted output or tool call is not a paused turn.
    const accepting = nativeScope({ acceptedToolCallDigests: new Set([assistantToolCallDigest(tail(FIRST).content, tail(FIRST).source.replayState)]) });
    expect(decide(invented, openNative(...CLAUDE), request, accepting)).toBe(invalid);
    expect(evaluateEgress(invented, nativeBinding(...CLAUDE), nativeScope()).decision).toBe('refuse');
    expect(decide(pauseOf().next, openNative(...CLAUDE))).toBe(invalid);
    const overtaken = pauseOf();
    expect(decide(payloadOf(CLAUDE, { messages: [ask('另一个合成问题。')] }), overtaken.authority)).toBe('transmit-remote');
    expect(decide(overtaken.next, overtaken.authority)).toBe(invalid);
    const used = pauseOf();
    expect(decide(used.next, used.authority)).toBe('transmit-remote');
    expect(decide(used.next, used.authority)).toBe(invalid);
    expect(() => used.turn.pause(tail(FIRST), null)).toThrowError();
  });

  it('is refused when a late answer pauses a turn that a newer request replaced', () => {
    const authority = openNative(...CLAUDE);
    const turn = redeemNativeWebTicket(nativeTicket(payloadOf(CLAUDE), authority, request).ticket!, payloadOf(CLAUDE), request)!;
    expect(decide(payloadOf(CLAUDE), authority)).toBe('transmit-remote');
    const late = turn.pause(tail(FIRST), null);
    expect(decide(late, authority)).toBe(invalid);
  });

  it.each<[string, (next: AssembledModelPayload) => AssembledModelPayload, NativeWebRequest?]>([
    ['an answer that differs in one field', (next) => ({ ...next, messages: [next.messages[0]!, tail([{ ...FIRST[0]!, signature: 'S2' }, ...FIRST.slice(1)])] })],
    ['an added answer', (next) => ({ ...next, messages: [...next.messages, tail(SECOND)] })],
    ['a forged search result', (next) => ({ ...next, messages: [next.messages[0]!, tail([...FIRST, SECOND[0]!])] })],
    ['a missing question', (next) => ({ ...next, messages: next.messages.slice(1) })],
    ['another question', (next) => ({ ...next, messages: [ask('另一个合成问题。'), next.messages[1]!] })],
    ['an added native tool', (next) => next, requestOf(CLAUDE, 'search', 'read')],
    ['another native tool', (next) => next, requestOf(CLAUDE, 'read')],
  ])('is refused with %s', (_name, change, native) => {
    const { authority, next } = pauseOf();
    expect(decide(change(next), authority, native)).toBe(invalid);
    expect(decide(next, authority)).toBe('transmit-remote');
  });

  it('keeps the order of two pauses and reads what precedes them again', () => {
    const { authority, next } = pauseOf();
    const second = pauseOf(authority, next, SECOND);
    const [question, one, two] = second.next.messages;
    expect(decide({ ...second.next, messages: [question!, two!, one!] }, authority)).toBe(invalid);
    expect(decide(second.next, authority, request, nativeScope(), { systemPrompt: '改写的系统提示。' })).not.toBe('transmit-remote');
    expect(decide(second.next, authority, request, nativeScope({ currentBindingDigest: () => null }))).toBe('binding-stale');
    expect(decide(second.next, authority)).toBe('transmit-remote');
  });
});
