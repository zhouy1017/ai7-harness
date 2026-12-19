import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evaluateRunBudgetCeiling, type UsageFacts } from '../../src/service/provider/classification.js';
import { CredentialBroker } from '../../src/service/provider/credential-broker.js';
import {
  EgressTicketBook, OPENCODE_GO_MODEL, OPENCODE_GO_ROUTE, assistantToolCallDigest, evaluateEgress, evaluateSearchServiceCall, toolResultKey, type EgressBindingFacts,
} from '../../src/service/provider/egress-gate.js';
import type { AssembledContentBlock, AssembledModelPayload } from '../../src/service/provider/payload.js';
import { PLATFORM_TOOL_SCHEMAS } from '../../src/service/provider/platform-tools.js';
import { PlatformToolSession } from '../../src/service/provider/platform-tool-session.js';
import { authorizeSearchCall, platformToolsFromProjection } from '../../src/service/provider/search-service.js';
import { CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES } from '../../src/shared/provider-configuration.generated.js';
import { DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE } from '../../src/shared/protected-secret-identity.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import { armHostAllowanceSet, armPerTicketHostAdmission, admitTicketHost, hostAllowanceSet, allowanceAdmitsConnection, installNodeNetworkDenial, ticketHostHolds } from '../../src/shared/network-denial.js';
import { searchToolsRule } from '../support/search-tools-policy.js';
import { resolveSourceCheckoutLaunchPolicySync, ORDINARY_PRODUCTION_ALLOWED_BINDINGS } from '../../src/service/launch-policy.js';
import { searchBackend } from '../../src/service/provider/search-backends/index.js';
import { buildRunReport, runReportReflectionNotRun, runReportUsageReconciles, type RunReportUsage } from '../../src/service/analysis/run-report.js';

const frozen = SEARCH_BACKENDS.find((entry) => entry.id === 'search-tinyfish')!;
const shipped = SEARCH_BACKENDS.filter((entry) => entry.shipped);
const MODEL = { host: 'opencode.ai', port: 443 };
// Exactly what `src/service/index.ts` arms under developer-live: the model endpoint's single host, then per-ticket admission,
// then the process-wide denial. No search backend host is armed; the frozen one opens only for a redeemed ticket.
armHostAllowanceSet([MODEL]);
armPerTicketHostAdmission();
installNodeNetworkDenial();
/** The shipped backend hosts a connection may address at this instant. */
const openBackendHosts = (): string[] => shipped.filter((entry) => allowanceAdmitsConnection([{ host: entry.host, port: 443 }])).map((entry) => entry.host!);
const binding: EgressBindingFacts = { bindingDigest: 'a'.repeat(64), route: 'opencode-go', model: 'deepseek-v4.1-flash', systemPrompt: '',
  admittedUserMessages: new Set(), outboundDataCategory: 'public-or-synthetic',
  policy: { operationalScope: 'developer-live', providerProcessingVersion: 'v18', liveTransmissionAllowed: true, authorizedLiveTransmissionCount: 'bounded-by-run' },
  platformTools: platformToolsFromProjection(searchToolsRule()),
  searchBackend: { backendId: frozen.id, host: frozen.host!, endpoint: frozen.endpoint!, credentialSlot: frozen.credentialSlot, credentialReference: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
};
const scope = { currentBindingDigest: () => 'a'.repeat(64), acceptedOutputDigests: new Set<string>(), ceilingState: () => 'within' as const };

/** The report boundary after a native search spends the ceiling before the next model turn. */
function budgetStoppedReport(platformTools: RunReportUsage) {
  const empty = { requests: 0, inputTokens: 0, outputTokens: 0 };
  return buildRunReport({ platformTools, runRecordId: 'run-native', taskIntentId: 'task-native', attemptId: 'attempt-native', resultSetRevisionId: null,
    classification: 'failed', recordedAt: '2026-11-06T00:00:00.000Z', spans: new Map(),
    usage: { units: empty, 'cross-unit-reduction': empty, 'assurance-sampling': empty }, unitRows: [], submitted: 0, adaptations: [], gaps: [],
    crossUnit: { state: 'not-run', reason: '预算已达到' },
    sample: { state: 'not-run', seed: null, size: 0, candidateCount: 0, strata: [], dispositions: [], precision: [], usage: null, reason: '预算已达到' },
    findingCounts: [], terminalFailure: { code: 'run-budget-ceiling-reached', reason: '任务运行预算上限已达到' },
  }, runReportReflectionNotRun('预算已达到'));
}

describe('frozen backend egress and per-Run tool accounting', () => {
  it.each(['openai-platform', 'anthropic-claude', 'deepseek-open-platform'] as const)('accounts %s native search once in usage, the ceiling and Run Report', async (route) => {
    const configured = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === route)!;
    const reference = '11111111-1111-4111-8111-111111111111';
    const policy = resolveSourceCheckoutLaunchPolicySync(process.cwd(), 'ordinary-production', { ...configured, credentialReference: reference });
    const adapter = searchBackend(`search-${route.split('-')[0]}`);
    const tools = platformToolsFromProjection(policy.providerProcessing.admittedRules.find((rule) => rule.ruleId === 'ordinary-production-review'));
    const reads: string[] = []; let sends = 0;
    const spent: UsageFacts[] = [];
    const runScope = { ...scope, ceilingState: (): 'reached' | 'within' => evaluateRunBudgetCeiling(spent, { kind: 'tokens', maxTotalTokens: 120 }).state === 'reached' ? 'reached' : 'within' };
    const broker = new CredentialBroker({ resolve: async (uuid) => { reads.push(uuid); return 'synthetic-key'; } }, { developmentReferences: 'refused' });
    expect(await broker.checkPlanReadiness(adapter.declaration.credentialSlot, reference)).toBe('present');
    const session = new PlatformToolSession({ binding: { ...binding, route, model: configured.model, platformTools: tools,
      policy: { operationalScope: 'ordinary-production', providerProcessingVersion: 'v34', liveTransmissionAllowed: true, authorizedLiveTransmissionCount: 'bounded-by-run' },
      searchBackend: { backendId: adapter.declaration.id, host: adapter.declaration.host!, endpoint: adapter.declaration.endpoint!, credentialSlot: adapter.declaration.credentialSlot, credentialReference: reference } },
      scope: runScope, broker, onUsage: (usage) => spent.push(usage), purpose: 'provider-free-native-search', admitHost: admitTicketHost,
      fetch: async (url, init) => {
        sends += 1; expect(url).toBe(adapter.declaration.endpoint);
        expect(JSON.parse(String(init.body)).model).toBe(configured.model);
        const bearer = adapter.declaration.headerForm === 'authorization-bearer';
        expect(init.headers[bearer ? 'authorization' : 'x-api-key']).toBe(bearer ? 'Bearer synthetic-key' : 'synthetic-key');
        return new Response(JSON.stringify(route === 'openai-platform'
          ? { output: [{ action: { sources: [{ title: 'Public source', url: 'https://example.org/source' }] } }], usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 70 }, output_tokens_details: { reasoning_tokens: 10 } } }
          : { content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', title: 'Public source', url: 'https://example.org/source' }] }], usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 70, cache_creation_input_tokens: 20 } }));
      } });
    const signal = new AbortController().signal;
    const call = { tool: 'websearch' as const, callId: 'native', arguments: { query: 'public fact' }, signal, dispatch: { token: Symbol(), active: () => true } };
    expect((await session.execute(call)).text).toContain('https://example.org/source');
    await session.execute({ ...call, callId: 'cached', dispatch: { token: Symbol(), active: () => true } });
    expect({ sends, releases: broker.releaseCount, reads, holds: ticketHostHolds() }).toEqual({ sends: 1, releases: 1, reads: [reference, reference], holds: 0 });
    expect(session.usage).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    expect(spent).toEqual([{ inputTokens: 100, outputTokens: 20 }]);
    const report = budgetStoppedReport(session.usage);
    expect(report.usagePerStage['platform-tools']).toMatchObject({ requests: 1, inputTokens: 100, outputTokens: 20 });
    expect(runReportUsageReconciles(report, { requests: 1, inputTokens: 100, outputTokens: 20 })).toBe(true);
    session.startUnit(true);
    expect((await session.execute({ ...call, callId: 'after-ceiling', arguments: { query: 'another public fact' }, dispatch: { token: Symbol(), active: () => true } })).text).toContain('任务运行预算上限已达到');
    expect(sends).toBe(1);
  });
  it('holds exactly the model host at rest; no backend host and no global fetch is admitted', async () => {
    expect(hostAllowanceSet()).toEqual([MODEL]);
    expect(allowanceAdmitsConnection([MODEL])).toBe(true);
    expect(openBackendHosts()).toEqual([]);
    expect(ticketHostHolds()).toBe(0);
    await expect(globalThis.fetch(`https://${frozen.host}/`)).rejects.toMatchObject({ code: 'AI7_OUTBOUND_NETWORK_DENIED' });
    expect(() => EgressTicketBook.open({ ...binding, policy: { operationalScope: 'development-ci', providerProcessingVersion: 'v1', liveTransmissionAllowed: false, authorizedLiveTransmissionCount: 0 } }, scope)).toThrow(/NOT_NAMED/);
    const book = EgressTicketBook.open(binding, scope);
    const alien = { ...binding, searchBackend: { ...binding.searchBackend!, backendId: 'search-brave', host: 'other.example.org' } };
    expect(evaluateSearchServiceCall({ arguments: { tool: 'websearch', query: 'public fact' } }, alien, scope, book).decision).toBe('refuse');
  });

  it('searches a query once across units, binds fetches to citations and records counts, bytes and provenance', async () => {
    let searches = 0; let pages = 0;
    // What the process admits at the instant each request leaves: the model host, plus exactly the one host its ticket opened.
    const opened: Array<{ to: string; backends: string[]; page: boolean; model: boolean }> = [];
    const session = new PlatformToolSession({ binding, scope, broker: new CredentialBroker({ resolve: async () => 'synthetic-key' }),
      purpose: 'provider-free-boundary', admitHost: admitTicketHost,
      fetch: async (url) => {
        opened.push({ to: new URL(url).hostname, backends: openBackendHosts(), page: allowanceAdmitsConnection([{ host: 'example.org', port: 443 }]), model: allowanceAdmitsConnection([MODEL]) });
        if (new URL(url).hostname === frozen.host) { searches += 1; return new Response(JSON.stringify({ results: [{ title: 'Public source', url: 'https://example.org/source', snippet: 'Public fact' }] })); }
        expect(url).toBe('https://example.org/source'); pages += 1;
        return new Response('<html><body><h1>Public source</h1><p>Public fact</p></body></html>', { headers: { 'content-type': 'text/html' } });
      },
    });
    const search = { tool: 'websearch' as const, arguments: { query: 'public fact' }, signal: new AbortController().signal };
    const dispatch = { token: Symbol(), active: () => !search.signal.aborted };
    const first = await session.execute({ ...search, callId: 'one', dispatch });
    expect(await session.execute({ ...search, callId: 'repeat', dispatch: { token: Symbol(), active: () => !search.signal.aborted } })).toEqual(first);
    const second = await session.execute({ ...search, callId: 'different', arguments: { query: 'a different public fact' }, dispatch: { token: Symbol(), active: () => !search.signal.aborted } });
    expect(second).toMatchObject({ sourceUrl: null, text: expect.stringContaining('本单元的检索次数已用完') });
    expect(session.breakerState).toBe('intact');
    expect(session.unitDisclosure).toBe('联网核查已完成');
    expect(session.usage.refusedSearchCalls).toBe(1);
    session.admit({ ...first, tool: 'websearch', callId: 'one', dispatch });
    expect([...session.egressScope.admittedToolResults!.values()][0]).toMatchObject({ sourceKind: 'tool', backendId: frozen.id, host: frozen.host });
    session.startUnit();
    expect(await session.execute({ ...search, callId: 'two', dispatch: { token: Symbol(), active: () => !search.signal.aborted } })).toEqual(first);
    const bad = await session.execute({ callId: 'uncited', tool: 'webfetch', arguments: { url: 'https://example.org/not-cited' }, signal: new AbortController().signal, dispatch: { token: Symbol(), active: () => true } });
    expect(bad.sourceUrl).toBeNull();
    const page = await session.execute({ callId: 'cited', tool: 'webfetch', arguments: { url: 'https://example.org/source' }, signal: new AbortController().signal, dispatch: { token: Symbol(), active: () => true } });
    expect(page.text).toContain('# Public source');
    expect(searches).toBe(1); expect(pages).toBe(1);
    expect(opened).toEqual([
      { to: frozen.host, backends: [frozen.host], page: false, model: true },
      { to: 'example.org', backends: [], page: true, model: true },
    ]);
    expect(openBackendHosts()).toEqual([]); expect(ticketHostHolds()).toBe(0);
    expect(session.usage).toMatchObject({ requests: 2, searchCalls: { 'search-tinyfish': 1 }, fetchCount: 1 });
    expect(session.usage.fetchBytes).toBeGreaterThan(0);
    expect(session.provenance).toHaveLength(2);
    expect(session.provenance.every((entry) => /^[0-9a-f]{64}$/u.test(entry.argumentsDigest) && /^[0-9a-f]{64}$/u.test(entry.responseDigest))).toBe(true);
    // A new unit has its own query allowance; the Run still freezes the same backend.
    session.startUnit();
    await session.execute({ ...search, callId: 'new-unit-query', arguments: { query: 'another public fact' }, dispatch: { token: Symbol(), active: () => !search.signal.aborted } });
    expect(searches).toBe(2);
  });

  it('discloses incomplete research when the unit exhausted its query without obtaining a result', async () => {
    let sends = 0;
    const session = new PlatformToolSession({ binding, scope, broker: new CredentialBroker({ resolve: async () => 'synthetic-key' }),
      purpose: 'provider-free-empty', admitHost: admitTicketHost, fetch: async () => { sends += 1; return new Response(JSON.stringify({ results: [] })); },
    });
    const call = { tool: 'websearch' as const, signal: new AbortController().signal };
    await session.execute({ ...call, callId: 'first', arguments: { query: 'public empty fact' }, dispatch: { token: Symbol(), active: () => !call.signal.aborted } });
    const refused = await session.execute({ ...call, callId: 'second', arguments: { query: 'different public fact' }, dispatch: { token: Symbol(), active: () => !call.signal.aborted } });
    expect(refused.text).toContain('联网核查未完成');
    expect(session.unitDisclosure).toBe('联网核查未完成');
    expect(session.breakerState).toBe('intact');
    expect(sends).toBe(1);
    expect(session.usage.refusedSearchCalls).toBe(1);
  });

  it('records each failed submission by its class — rate, quota, auth, server, missing key, transport — and sends once (Issue #1181)', async () => {
    const cases: Array<[string, () => Promise<Response>, string | null]> = [
      ['rate', async () => new Response('{"error":{"message":"provider words"}}', { status: 429 }), 'synthetic-key'],
      ['quota', async () => new Response('{}', { status: 402 }), 'synthetic-key'],
      ['auth', async () => new Response('{}', { status: 401 }), 'synthetic-key'],
      ['server', async () => new Response('{}', { status: 503 }), 'synthetic-key'],
      ['credential-missing', async () => new Response('{"results":[]}'), null],
      ['transport', async () => { throw new TypeError('fetch failed'); }, 'synthetic-key'],
    ];
    for (const [failure, answer, key] of cases) {
      let sends = 0;
      const session = new PlatformToolSession({ binding, scope, broker: new CredentialBroker({ resolve: async () => key }), purpose: `provider-free-${failure}`,
        admitHost: admitTicketHost, fetch: async () => { sends += 1; return answer(); } });
      const call = { tool: 'websearch' as const, signal: new AbortController().signal };
      const result = await session.execute({ ...call, callId: failure, arguments: { query: `public fact ${failure}` }, dispatch: { token: Symbol(), active: () => !call.signal.aborted } });
      expect(result.sourceUrl).toBeNull();
      expect(result.text).not.toContain('provider words');
      expect(session.usage.searchFailures).toEqual({ [failure]: 1 });
      expect(sends).toBe(key === null ? 0 : 1);
    }
  });

  it.each([false, true])('counts cached lookups against both limits (alternating %s)', async alternating => {
    let sends = 0;
    const session = new PlatformToolSession({ binding, scope, broker: new CredentialBroker({ resolve: async () => 'synthetic-key' }),
      purpose: 'provider-free-breaker', admitHost: admitTicketHost, fetch: async () => { sends += 1; return new Response(JSON.stringify({ results: [] })); },
    });
    // One original plus three consecutive repeats, or 128 mixed cache hits and refusals.
    const limit = alternating ? 128 : 3;
    for (let n = 0; n < limit; n += 1) await session.execute({ tool: 'websearch', callId: `call-${n}`,
      arguments: { query: alternating && n % 2 ? `other fact ${n}` : 'public fact' },
      signal: new AbortController().signal, dispatch: { token: Symbol(), active: () => true } });
    expect(session.breakerState).toBe('intact');
    const last = await session.execute({ tool: 'websearch', callId: 'last', arguments: { query: 'public fact' }, signal: new AbortController().signal, dispatch: { token: Symbol(), active: () => true } });
    expect(last.text).toContain('联网核查未完成');
    expect(session.repeatedLookup).toBe(!alternating);
    if (!alternating) expect(last.text).toContain('连续重复三次');
    expect(session.breakerState).toBe('tripped');
    expect(sends).toBe(1);
  });

  it('counts every refused call as a round trip, so a model that keeps asking ends at 128 with 联网核查未完成', async () => {
    let sends = 0;
    const session = new PlatformToolSession({ binding, scope, broker: new CredentialBroker({ resolve: async () => 'synthetic-key' }),
      purpose: 'provider-free-refusals', admitHost: admitTicketHost,
      fetch: async () => { sends += 1; return new Response(JSON.stringify({ results: [{ title: 'Public source', url: 'https://example.org/source' }] })); },
    });
    const signal = new AbortController().signal;
    await session.execute({ tool: 'websearch', callId: 'first', arguments: { query: 'public fact' }, signal, dispatch: { token: Symbol(), active: () => !signal.aborted } });
    // 1 fresh search + 126 different queries + 1 malformed call = 128 round trips: refused, counted, not yet tripped.
    for (let n = 0; n < 126; n += 1) {
      expect((await session.execute({ tool: 'websearch', callId: `other-${n}`, arguments: { query: `public fact ${n}` }, signal, dispatch: { token: Symbol(), active: () => !signal.aborted } })).text).toContain('本单元的检索次数已用完');
    }
    expect((await session.execute({ tool: 'websearch', callId: 'malformed', arguments: { q: 'x' }, signal, dispatch: { token: Symbol(), active: () => !signal.aborted } })).text).toContain('参数不是');
    expect(session.breakerState).toBe('intact');
    expect(session.usage.refusedSearchCalls).toBe(126);
    const tripped = await session.execute({ tool: 'websearch', callId: 'other-last', arguments: { query: 'yet another public fact' }, signal, dispatch: { token: Symbol(), active: () => !signal.aborted } });
    expect(tripped.text).toContain('联网核查未完成');
    expect(session.breakerState).toBe('tripped');
    expect(session.unitDisclosure).toBe('联网核查未完成');
    expect(sends).toBe(1);
  });

  it('runs tool calls one at a time', async () => {
    let finish: (() => void) | undefined;
    const session = new PlatformToolSession({ binding, scope, broker: new CredentialBroker({ resolve: async () => 'synthetic-key' }),
      purpose: 'provider-free-sequential', admitHost: admitTicketHost,
      fetch: async () => { await new Promise<void>((resolve) => { finish = resolve; }); return new Response(JSON.stringify({ results: [] })); },
    });
    const signal = new AbortController().signal;
    const first = session.execute({ tool: 'websearch', callId: 'first', arguments: { query: 'public fact' }, signal, dispatch: { token: Symbol(), active: () => !signal.aborted } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await session.execute({ tool: 'webfetch', callId: 'second', arguments: { url: 'https://example.org/source' }, signal, dispatch: { token: Symbol(), active: () => !signal.aborted } })).text).toContain('顺序');
    finish!();
    await first;
    expect(ticketHostHolds()).toBe(0);
  });

  it('admits a search result only from the frozen backend host, or from the frozen 备用来源 host when one is bound (#1226)', () => {
    const UNIT = `分析单元 1/1 · 单元摘要 ${'1'.repeat(64)}\n[blk_${'a'.repeat(24)}] (paragraph) 合成段落。`;
    const CALL: AssembledContentBlock[] = [{ type: 'tool-call', id: 'call_1', name: 'websearch', arguments: '{"query":"public fact"}' }];
    const RESULT = '[{"title":"Public source","url":"https://example.org/source"}]';
    const facts: EgressBindingFacts = { ...binding, route: OPENCODE_GO_ROUTE, model: OPENCODE_GO_MODEL, systemPrompt: '合成系统提示。', admittedUserMessages: new Set([UNIT]) };
    const payload: AssembledModelPayload = { provider: OPENCODE_GO_ROUTE, model: OPENCODE_GO_MODEL, system: '合成系统提示。',
      tools: PLATFORM_TOOL_SCHEMAS.map((tool) => JSON.parse(JSON.stringify(tool)) as unknown),
      messages: [
        { role: 'user', content: [{ type: 'text', text: UNIT }], source: { kind: 'user' } },
        { role: 'assistant', content: CALL, source: { kind: 'model', provider: OPENCODE_GO_ROUTE, model: OPENCODE_GO_MODEL } },
        { role: 'user', content: [{ type: 'tool-result', toolCallId: 'call_1', content: [{ type: 'text', text: RESULT }] }], source: { kind: 'tool', callId: 'call_1' } },
      ] };
    const brave = shipped.find((entry) => entry.id === 'search-brave')!;
    const fallback = { ...binding.searchBackend!, backendId: brave.id, host: brave.host!, endpoint: brave.endpoint!, credentialSlot: brave.credentialSlot };
    const from = (sourceUrl: string, bound: EgressBindingFacts = facts) => evaluateEgress(payload, bound, { ...scope, acceptedToolCallDigests: new Set([assistantToolCallDigest(CALL)]),
      admittedToolResults: new Map([[toolResultKey('call_1', 'websearch'), { callId: 'call_1', tool: 'websearch', sourceUrl,
        sha256: createHash('sha256').update(RESULT).digest('hex'), byteCount: Buffer.byteLength(RESULT) }]]),
      breakerState: () => 'intact', citationAdmits: () => false });
    expect(from(frozen.endpoint!).decision).toBe('transmit-remote');
    for (const other of [...shipped.filter((entry) => entry.id !== frozen.id).map((entry) => entry.endpoint!), 'https://search.parallel.ai/mcp', `http://${frozen.host}/`]) {
      expect(from(other)).toMatchObject({ decision: 'refuse', reason: 'payload-out-of-scope' });
    }
    // The bound fallback's exact host is admitted too; every host neither frozen nor bound is still refused.
    expect(from(brave.endpoint!, { ...facts, searchFallback: fallback }).decision).toBe('transmit-remote');
    for (const other of shipped.filter((entry) => entry.id !== frozen.id && entry.id !== brave.id).map((entry) => entry.endpoint!)) {
      expect(from(other, { ...facts, searchFallback: fallback })).toMatchObject({ decision: 'refuse', reason: 'payload-out-of-scope' });
    }
  });

  it('releases a search key only for its own frozen slot and never against transmit-remote', async () => {
    const resolve = { resolve: async () => 'synthetic-key' };
    const args = { tool: 'websearch' as const, query: 'public fact' };
    const redeemed = (reference: string) => {
      const facts = { ...binding, searchBackend: { ...binding.searchBackend!, credentialReference: reference } };
      const book = EgressTicketBook.open(facts, scope);
      const decision = evaluateSearchServiceCall({ arguments: args }, facts, scope, book);
      if (decision.decision !== 'call-search-service') throw new Error('expected a search ticket');
      authorizeSearchCall({ ticket: decision.ticket, book, arguments: args });
      return decision.ticket;
    };
    const slot = (credentialReference: string, slotId: string = frozen.credentialSlot) =>
      ({ bindingDigest: binding.bindingDigest, modelRole: 'Main Editorial Role' as const, slot: slotId as typeof frozen.credentialSlot, credentialReference });
    const broker = new CredentialBroker(resolve);
    // Another slot's development reference (the model's own) is never handed to a search host.
    const modelKey = redeemed(DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE);
    await expect(broker.releaseTo(slot(DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE), modelKey, async () => 'never')).rejects.toMatchObject({ code: 'CREDENTIAL_RELEASE_REFUSED' });
    await expect(broker.releaseTo(slot(DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE, 'opencode-go'), modelKey, async () => 'never')).rejects.toMatchObject({ code: 'CREDENTIAL_RELEASE_REFUSED' });
    const ownReference = CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES[frozen.credentialSlot];
    const own = redeemed(ownReference);
    // A transmit-remote decision for the same binding releases a model slot, never a search slot.
    const transmit = { decision: 'transmit-remote', ticketId: 'ticket', bindingDigest: binding.bindingDigest, payloadDigest: 'b'.repeat(64) } as unknown as Parameters<CredentialBroker['releaseTo']>[1];
    await expect(broker.releaseTo(slot(ownReference), transmit, async () => 'never')).rejects.toMatchObject({ code: 'CREDENTIAL_RELEASE_REFUSED' });
    expect(await broker.releaseTo(slot(ownReference), own, async (value) => value.length)).toBe('synthetic-key'.length);
    // Once only, and never under ordinary production for a development reference.
    await expect(broker.releaseTo(slot(ownReference), own, async () => 'never')).rejects.toMatchObject({ code: 'CREDENTIAL_RELEASE_REFUSED' });
    await expect(new CredentialBroker(resolve, { developmentReferences: 'refused' }).releaseTo(slot(ownReference), redeemed(ownReference), async () => 'never'))
      .rejects.toMatchObject({ code: 'CREDENTIAL_DEVELOPMENT_REFERENCE_REFUSED' });
    expect(broker.releaseCount).toBe(1);
  });
});
