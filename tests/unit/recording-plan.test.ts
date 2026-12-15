import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { taskSkillsPermitted } from '../../src/service/analysis/task-skills.js';
import { liveKindRule } from '../../src/service/analysis/live-kind-admission.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { developerLiveBindingFor, DEVELOPER_LIVE_POLICY_BINDING } from '../../src/service/launch-policy.js';
import { RECORDING_SKILL_INTENT, RECORDING_SKILL_TEXT } from '../../src/service/fast-role/recording-skills.js';
import { FastRoleExecutionOwner, fastRoleLiveRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { CredentialBroker } from '../../src/service/provider/credential-broker.js';
import { PROVIDER_ROUTE_PROFILES } from '../../src/service/provider/deepseek-adapter.js';
import { transmitOnce } from '../../src/service/provider/live-transmission.js';
import { modelProfileFor } from '../../src/service/provider/model-profile.js';
import { nativeWebTerms } from '../../src/service/provider/native-web-rule.js';
import { isModelCallLine, ProviderResultCache } from '../../src/service/provider/provider-result-cache.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import { composeSearchCandidateProbe, probeConfiguredSearchBackend } from '../../src/service/provider/search-service.js';
import { nativeWebOf } from '../../src/service/provider/web-access.js';
import { SKILL_LABEL_CONTRACT, SKILL_WRITING_CONTRACTS } from '../../src/service/skill-library/writing-contract.js';
import type { RecordingProvider } from '../../src/service/recording-launch.js';
import { modelRoleOfTaskKind } from '../../src/shared/protocol/model-roles.js';
import { parseValidationCase, parseValidationDelta, type DevelopmentValidationIntent } from '../../src/shared/protocol.js';
import { CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES, CONFIGURED_RUNTIME_MODEL_TABLE } from '../../src/shared/provider-configuration.generated.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';
import { recordingLaunch, recordingPolicy, temporaryLedger } from '../support/recording-rehearsal.js';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import * as planning from '../../tools/recording-plan.mjs';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { evaluationRequest } from '../../tools/search-backend-evaluation/vendors.mjs';

// The offline preparation of the ADR 0108 recording (Issue #1829): the plan against the product's own admission, and the guard
// in front of the real transmission owner. Nothing here reaches a network, a credential or a recorded ledger.
interface Row { id: string; provider: RecordingProvider; kind: string; sample: string; entry: string; native?: 'search' | 'read'; input: string;
  record: boolean; calls: number; callLimit: number; tokens: number; cutShort: number }
interface Plan { rows: Row[]; totals: Record<'all' | 'ready' | 'blocked' | 'current', { cases: number; calls: number; tokens: number }>;
  providers: Array<{ provider: RecordingProvider; share: number; tokens: number; actualShare: number }>; liveTest: Array<{ provider: string; role: string }> }
interface Guard { stops: Array<{ code: string; reason?: string }>; sent(caseId: string): number }
const { recordingPlan, recordingGuard, installRecordingGuard, CALL_POINTS, GAPS } = planning as unknown as {
  recordingPlan(root?: string, points?: ReadonlyArray<Record<string, unknown>>): Plan; recordingGuard(options?: { plan?: Plan }): Guard;
  installRecordingGuard(guard: Guard, env?: Record<string, string>): () => void; CALL_POINTS: ReadonlyArray<Record<string, unknown>>; GAPS: Record<string, string> };
const plan = recordingPlan();
const pairs = CONFIGURED_RUNTIME_MODEL_TABLE.recordingProviders;
let ledger: ReturnType<typeof temporaryLedger>;
beforeEach(() => { ledger = temporaryLedger(); });
afterEach(() => { ledger.dispose(); });

describe('the plan', () => {
  it('names each case once, keeps it whole on one provider and divides the estimate 4:4:1:1', () => {
    expect(new Set(plan.rows.map(({ id }) => id)).size).toBe(plan.rows.length);
    for (const { id, provider } of plan.rows) expect(parseValidationCase(`four-provider-recording-${provider}/${id}`), id).not.toBeNull();
    for (const { provider, share, actualShare } of plan.providers) expect(Math.abs(actualShare - share) / share, provider).toBeLessThan(0.06);
    expect(plan.providers.reduce((sum, { tokens }) => sum + tokens, 0)).toBe(plan.totals.all.tokens);
    expect(plan.totals.ready.cases + plan.totals.blocked.cases).toBe(plan.totals.all.cases);
  });

  it('gives no case to a provider whose output limit would have cut its recorded answers', () => {
    expect(plan.rows.filter(({ cutShort }) => cutShort > 0)).toEqual([]);
    const moved = recordingPlan(undefined, CALL_POINTS.map((point) => point.id === 'baseline-analysis' ? { ...point, provider: 'openai-platform' } : point));
    expect(moved.rows.find(({ id }) => id === 'baseline-analysis')!.cutShort).toBeGreaterThan(0);
  });

  it('keeps every estimate under the ceiling a launch sets when it names none', () => {
    const ceiling = DEVELOPER_LIVE_POLICY_BINDING.defaultRunBudgetCeilingTokensPerFrozenUnit * 8;
    for (const { id, tokens } of plan.rows) expect(tokens, id).toBeLessThan(ceiling);
  });
});

/** The kinds a recording launch opens only under their own case; a developer-live launch had the others already. */
const SHARED = new Set(['review-finding-dialogue', 'learning-curation', 'skill-writing', 'skill-label-translation', 'factual-recheck', 'editorial-review/publication-risk', 'editorial-review/plot-consistency',
  'global-agent-dialogue', 'global-agent-scoped-dialogue', 'standards-table-formatting', 'guideline-clause-formatting', 'retrieval-query-expansion', 'retrieval-rerank', 'model-connection-test']);
describe('the plan against the product\'s admission', () => {
  it.each(plan.rows.map((entry) => [entry.id, entry] as const))('%s', (id, { provider, kind, entry }) => {
    const launch = recordingLaunch(provider, id, ledger.root), policy = recordingPolicy(launch);
    const background = liveKindRule(policy, kind, [], 'background');
    const rule = liveKindRule(policy, kind) ?? background;
    const tier = modelRoleOfTaskKind(kind).endsWith('-pro') ? 'pro' : 'flash', expected = pairs[provider][tier];
    expect(developerLiveBindingFor(launch, kind)).toMatchObject({ route: expected.route, model: expected.model, reasoningEffort: 'high' });
    expect(['ready', ...Object.keys(GAPS)]).toContain(entry);
    expect(rule).toMatchObject({ route: expected.route, model: expected.model, endpoint: expected.endpoint });
    // Only the named case opens an entry a recording shares with ordinary production.
    const other = recordingPolicy(recordingLaunch(provider, 'unlisted', ledger.root));
    expect(SHARED.has(kind)).toBe((liveKindRule(other, kind) ?? liveKindRule(other, kind, [], 'background')) === null);
    expect(taskSkillsPermitted(kind, 'developer-live', policy)).toBe(id === 'review-with-skills');
    expect(taskSkillsPermitted(kind, 'developer-live', other)).toBe(false);
  });

  it.each(plan.rows.filter(({ native }) => native !== undefined).map((entry) => [entry.id, entry] as const))('%s admits the model\'s own tool for its kind alone', (id, { provider, kind, native }) => {
    const policy = recordingPolicy(recordingLaunch(provider, id, ledger.root)), other = recordingPolicy(recordingLaunch(provider, 'typos-and-usage', ledger.root));
    const bound = pairs[provider].pro, rule = liveKindRule(policy, kind) ?? liveKindRule(policy, kind, [], 'background');
    expect(nativeWebOf(bound.route, bound.model)[native!]).not.toBeNull();
    expect(nativeWebTerms(rule, kind)).toMatchObject({ search: true, read: native === 'read' });
    expect(policy.providerProcessing.admittedRules.filter((entry) => 'nativeWeb' in entry)).toEqual([rule]);
    expect(other.providerProcessing.admittedRules.some((entry) => 'nativeWeb' in entry)).toBe(false);
  });

  it('has one native case for each ability a recording model declares, and none for one it does not', () => {
    const declared = (Object.keys(pairs) as RecordingProvider[]).flatMap((provider) => (['search', 'read'] as const)
      .filter((ability) => nativeWebOf(pairs[provider].pro.route, pairs[provider].pro.model)[ability] !== null).map((ability) => `${provider}/${ability}`));
    expect(plan.rows.filter(({ native }) => native !== undefined).map(({ provider, native }) => `${provider}/${native}`).sort()).toEqual(declared.sort());
    expect(declared).not.toContain('openai-platform/read');
    expect(declared.some((entry) => entry.startsWith('opencode-go/'))).toBe(false);
  });
});

describe('writing, translating and labelling the fixed Skill under a recording launch', () => {
  const answers = { write: { schema: 'ai7.skill-writing.result/1', status: 'complete', name: '核对章题', description: '合成说明', instructions: '逐条核对。' },
    translate: { schema: 'ai7.skill-writing.result/1', status: 'complete', description: '合成译文', instructions: '逐条核对章题。' }, label: { items: [{ n: 1, name: '核对章题', description: '核对章题格式' }] } };
  let uninstall: (() => void) | null = null, bridge: SkillLibraryBridge | null = null;
  const owners: FastRoleExecutionOwner[] = [];
  afterEach(() => { uninstall?.(); uninstall = null; for (const owner of owners.splice(0)) owner.dispose(); bridge?.close(); bridge = null; });

  /** The shipped library over the recording owner of one named case; each synthetic answer costs the same. */
  async function library(caseId: string, answer: object, provider: RecordingProvider = 'opencode-go', skillText = RECORDING_SKILL_TEXT) {
    const launch = recordingLaunch(provider, caseId, ledger.root), bodies: Array<{ model: string; reasoning_effort: string; max_tokens: number; tools?: unknown[]; messages: Array<{ content: string }> }> = [];
    const fetch: typeof globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(String(init!.body)) as typeof bodies[number]);
      if (answer instanceof Error) throw answer;
      return Response.json({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5 } }); };
    const owner = new FastRoleExecutionOwner({ requestGovernor: new ModelRequestGovernor(), fixture: null,
      live: fastRoleLiveRoutes({ launch, nativeFetch: fetch }, recordingPolicy(launch), { resolve: async () => 'placeholder-not-a-credential' }) });
    owners.push(owner);
    bridge?.close();
    bridge = await openSkillLibraryBridge({ 'check/SKILL.md': skillText });
    bridge.restart().connectModel(owner);
    const call = bridge.skillLibrary;
    const write = async (intent = RECORDING_SKILL_INTENT) => {
      const request = { task: 'write', target: { kind: 'new' }, intent } as const, { reviewDigest } = await call<'writing-preview'>({ action: 'writing-preview', request });
      return call<'writing'>({ action: 'writing', workId: randomUUID(), request, reviewDigest });
    };
    const translate = async () => {
      const { draftId, version } = await call<'draft-start'>({ action: 'draft-start', entries: [{ path: 'SKILL.md', text: skillText }] });
      const request = { task: 'translate', target: { kind: 'draft', draftId, version } } as const, { reviewDigest } = await call<'writing-preview'>({ action: 'writing-preview', request });
      return call<'writing'>({ action: 'writing', workId: randomUUID(), request, reviewDigest });
    };
    const label = async () => {
      const found = await call<'github-find'>({ action: 'github-find', workId: randomUUID(), address: { repository: 'Synthetic/Skills', directory: 'check' } });
      const shown = await call<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: (found as { findId: string }).findId, directories: ['check'] });
      const { previewId, reviewDigest } = (shown as { previews: ReadonlyArray<{ previewId: string; reviewDigest: string }> }).previews[0]!;
      return call<'translate-labels'>({ action: 'translate-labels', workId: randomUUID(), items: [{ previewId, reviewDigest }] });
    };
    return { bodies, write, translate, label };
  }

  it.each([['write', 'skill-writing', 'drafted', SKILL_WRITING_CONTRACTS.write], ['translate', 'skill-writing', 'drafted', SKILL_WRITING_CONTRACTS.translate], ['label', 'skill-label-translation', 'translated', SKILL_LABEL_CONTRACT]] as const)(
    '%s asks 前台 Flash once at high within its own limit, and the same request again replays', async (action, caseId, status, contract) => {
      // The label's own gap is where its preview comes from; here the preview is a stand-in's, so the entry itself is what is asked.
      const guard = recordingGuard({ plan: recordingPlan(undefined, CALL_POINTS.map((point) => point.id === caseId ? { ...point, entry: 'ready' } : point)) }); uninstall = installRecordingGuard(guard, {});
      const first = await library(caseId, answers[action]);
      expect(await first[action]()).toMatchObject({ status });
      expect(first.bodies).toMatchObject([{ model: pairs['opencode-go'].flash.model, reasoning_effort: 'high', max_tokens: contract.budget.maxOutputTokens }]);
      expect([first.bodies[0]!.messages[0]!.content, first.bodies[0]!.tools ?? []]).toEqual([contract.systemPrompt, []]);
      const again = await library(caseId, answers[action]);
      expect(await again[action]()).toMatchObject({ status });
      expect([again.bodies.length, guard.sent(caseId), guard.stops]).toEqual([0, 1, []]);
    });

  it('labels through the trusted preview entry, yet stays blocked under the plan as it stands and never repeats a lost answer', async () => {
    // The shipped reader, preview and confirmation over a held repository; no public one carries the fixed Skill, so the plan refuses the case.
    const blocked = recordingGuard(); uninstall = installRecordingGuard(blocked, {});
    const closed = await library('skill-label-translation', answers.label);
    expect(await closed.label()).toMatchObject({ status: 'not-answered' });
    expect([closed.bodies.length, blocked.stops.map(({ code }) => code)]).toEqual([0, ['RECORDING_ENTRY_MISSING']]);
    uninstall();
    const open = recordingPlan(undefined, CALL_POINTS.map((point) => point.id === 'skill-label-translation' ? { ...point, entry: 'ready' } : point));
    uninstall = installRecordingGuard(recordingGuard({ plan: open }), {});
    const lost = await library('skill-label-translation', new Error('synthetic disconnect'));
    expect(await lost.label()).toMatchObject({ status: 'not-answered', outcomeUnknown: true });
    expect(await lost.label()).toMatchObject({ status: 'not-answered' });
    expect(lost.bodies).toHaveLength(1);
  });

  it('refuses without the guard, with other words or under another case, sends nothing, and works once all are right', async () => {
    const { write, bodies } = await library('skill-writing', answers.write);
    await expect(write()).rejects.toMatchObject({ code: 'SKILL_MODEL_UNAVAILABLE' });
    const guard = recordingGuard(); uninstall = installRecordingGuard(guard, {});
    expect(await write('写一个本社的审稿技能')).toMatchObject({ status: 'not-answered', outcomeUnknown: false });
    const own = await library('skill-label-translation', answers.label, 'opencode-go', RECORDING_SKILL_TEXT.replace('headings', 'names'));
    expect(await own.label()).toMatchObject({ status: 'not-answered', outcomeUnknown: false });
    await expect(own.write()).rejects.toMatchObject({ code: 'SKILL_MODEL_UNAVAILABLE' });
    expect([bodies.length, own.bodies.length, guard.stops]).toEqual([0, 0, []]);
    const right = await library('skill-writing', answers.write);
    expect(await right.write()).toMatchObject({ status: 'drafted' });
    expect(right.bodies).toHaveLength(1);
  });
});

describe('the separate search step of ADR 0108', () => {
  it.each([['search-openai', 'openai-native-search-v1'], ['search-anthropic', 'anthropic-native-search-v1']] as const)('%s has no path under a recording launch and stops before a key or a send', async (backendId, candidateId) => {
    const resolve = vi.fn(async () => 'placeholder-not-a-credential'), fetch = vi.fn(), admitHost = vi.fn(() => () => undefined);
    const launchPolicy = recordingPolicy(recordingLaunch('openai-platform', 'typos-and-usage', ledger.root));
    const broker = new CredentialBroker({ resolve }, { developmentReferences: 'admitted' });
    expect(SEARCH_BACKENDS.find(({ id }) => id === backendId)).toMatchObject({ shipped: false, exclusion: 'not-measured' });
    await expect(probeConfiguredSearchBackend({ backendId, policy: launchPolicy, connection: undefined, developmentReference: CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES[backendId],
      broker, fetch, admitHost })).rejects.toMatchObject({ code: 'SEARCH_BACKEND_NOT_SHIPPED' });
    await expect(composeSearchCandidateProbe({ backendId, candidateId, operationalScope: 'developer-live', launchPolicy, broker, fetch, admitHost,
      connection: () => undefined })).rejects.toMatchObject({ code: 'SEARCH_CANDIDATE_PROBE_SCOPE_REFUSED' });
    expect([resolve, fetch, admitHost].map((used) => used.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('is not served by the development evaluation either: one protocol is unknown to it and the other asks for another vendor\'s model', () => {
    const declared = (id: string) => SEARCH_BACKENDS.find((entry) => entry.id === id)!;
    expect(() => evaluationRequest(declared('search-openai'), '公开查询', 'placeholder')).toThrow('SEARCH_EVALUATION/protocol-unknown');
    const request = evaluationRequest(declared('search-anthropic'), '公开查询', 'placeholder') as { url: string; body: string };
    expect(new URL(request.url).hostname).toBe('api.anthropic.com');
    expect(JSON.parse(request.body)).toMatchObject({ model: 'deepseek-flash' });
  });
});

describe('the guard in front of the transmission owner', () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => { uninstall?.(); uninstall = null; });

  /** One offline send through the real owner; the body is built as the route's shape, with the effort the plan requires. */
  async function rehearse(provider: RecordingProvider, caseId: string, guard: Guard, reply: () => Promise<Response> = async () => Response.json({
    content: [{ type: 'text', text: '合成答复。' }], stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 5 } })) {
    uninstall?.();
    uninstall = installRecordingGuard(guard, {});
    const cache = new ProviderResultCache(ledger.root);
    await cache.open();
    const fetch = vi.fn(reply);
    const send = (step: string, words: string, options: { tier?: 'pro' | 'flash'; effort?: string; delta?: string; signal?: AbortSignal; model?: string } = {}) => {
      const bound = pairs[provider][options.tier ?? 'pro'], model = options.model ?? bound.model, effort = options.effort ?? 'high';
      const { validation } = recordingLaunch(provider, caseId, ledger.root), delta = options.delta === undefined ? null : parseValidationDelta(options.delta);
      const intent: DevelopmentValidationIntent = { ...validation!, delta };
      return transmitOnce(cache, fetch, { purpose: caseId, promptContractDigest: 'a'.repeat(64) }, { intent, step, requestShape: modelProfileFor(bound.route, bound.model)!.capabilities.requestShape },
        PROVIDER_ROUTE_PROFILES[bound.route], model, bound.endpoint, { method: 'POST', headers: {}, body: JSON.stringify({ model, output_config: { effort }, messages: [{ role: 'user', content: words }] }),
          ...(options.signal === undefined ? {} : { signal: options.signal }) });
    };
    const transmitted = () => cache.lines.filter(isModelCallLine).filter(({ outcome }) => outcome === 'transmitted' || outcome === 'failed').length;
    return { send, fetch, transmitted };
  }
  const codes = (guard: Guard) => guard.stops.map(({ code }) => code);

  it.each([
    ['a case the plan does not name', 'anthropic-claude', 'anything-else', {}, 'RECORDING_CASE_UNNAMED'],
    ['a case planned for another provider', 'anthropic-claude', 'publication-risk', {}, 'RECORDING_PROVIDER_MISMATCH'],
    ['a case that cannot be recorded yet', 'opencode-go', 'skill-label-translation', { tier: 'flash' }, 'RECORDING_ENTRY_MISSING'],
    ['a case the reviewed samples still answer', 'anthropic-claude', 'model-clarification', {}, 'RECORDING_SAMPLE_CURRENT'],
    ['a model outside the provider\'s pair', 'anthropic-claude', 'plot-consistency', { model: 'claude-haiku-5-5' }, 'RECORDING_BINDING_MISMATCH'],
    ['another reasoning effort', 'anthropic-claude', 'plot-consistency', { effort: 'medium' }, 'RECORDING_EFFORT_NOT_HIGH'],
  ] as const)('refuses %s before a claim or a send', async (_name, provider, caseId, options, code) => {
    const guard = recordingGuard(), { send, fetch, transmitted } = await rehearse(provider, caseId, guard);
    await expect(send('review-first/unit-1', '合成问题。', options)).rejects.toMatchObject({ code: 'RECORDING_RUNBOOK_PAUSED' });
    expect(codes(guard)).toEqual([code]);
    expect([fetch.mock.calls.length, transmitted()]).toEqual([0, 0]);
    // The refusal left nothing behind: the planned case asks the same question and is sent once.
    const ready = recordingGuard(), again = await rehearse('anthropic-claude', 'plot-consistency', ready);
    await expect(again.send('review-first/unit-1', '合成问题。')).resolves.toMatchObject({ status: 200 });
    expect([again.fetch.mock.calls.length, ready.stops.length]).toEqual([1, 0]);
  });

  it('stops at the case\'s call limit, and an exact replay neither counts nor sends', async () => {
    const limited = structuredClone(plan);
    limited.rows.find(({ id }) => id === 'plot-consistency')!.callLimit = 2;
    const guard = recordingGuard({ plan: limited }), { send, fetch } = await rehearse('anthropic-claude', 'plot-consistency', guard);
    await send('review-first/unit-1', '第一问。');
    await expect(send('review-first/unit-1', '第一问。')).resolves.toMatchObject({ replayed: true });
    await send('review-first/unit-2', '第二问。');
    await expect(send('review-first/unit-3', '第三问。')).rejects.toMatchObject({ code: 'RECORDING_RUNBOOK_PAUSED' });
    await expect(send('review-first/unit-2', '第二问。')).resolves.toMatchObject({ replayed: true });
    expect([fetch.mock.calls.length, guard.sent('plot-consistency'), codes(guard)]).toEqual([2, 2, ['RECORDING_CALLS_EXCEEDED']]);
  });

  it('stops the launch after a cancelled send, never repeats it by itself, and permits one declared retry', async () => {
    const cancel = new AbortController(), guard = recordingGuard();
    const lost = await rehearse('anthropic-claude', 'plot-consistency', guard, async () => { cancel.abort(); throw new DOMException('cancelled', 'AbortError'); });
    await expect(lost.send('review-first/unit-1', '第一问。', { signal: cancel.signal })).rejects.toThrow();
    await expect(lost.send('review-first/unit-2', '第二问。')).rejects.toMatchObject({ code: 'RECORDING_RUNBOOK_PAUSED' });
    expect(codes(guard)).toEqual(['RECORDING_SEND_NOT_ANSWERED', 'RECORDING_STOPPED']);
    expect(lost.fetch).toHaveBeenCalledTimes(1);
    const next = await rehearse('anthropic-claude', 'plot-consistency', recordingGuard());
    await expect(next.send('review-first/unit-1', '第一问。')).rejects.toMatchObject({ code: 'PROVIDER_VALIDATION_OUTCOME_UNKNOWN' });
    const delta = 'retry-unknown:sender-stopped-after-cancel';
    await expect(next.send('review-first/unit-1', '第一问。', { delta })).resolves.toMatchObject({ status: 200 });
    await expect(next.send('review-first/unit-1', '第一问。', { delta })).resolves.toMatchObject({ replayed: true });
    expect(next.fetch).toHaveBeenCalledTimes(1);
  });

  it('shows that a second question under one step needs a declared input difference', async () => {
    const { send, fetch } = await rehearse('anthropic-claude', 'plot-consistency', recordingGuard());
    await send('review-finding-dialogue/review-finding-dialogue', '为什么这样判断？');
    await expect(send('review-finding-dialogue/review-finding-dialogue', '请给出修正。')).rejects.toMatchObject({ code: 'PROVIDER_VALIDATION_SIMILAR_EVIDENCE' });
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(send('review-finding-dialogue/review-finding-dialogue', '请给出修正。', { delta: 'input:follow-up-question' })).resolves.toMatchObject({ status: 200 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('is never installed under CI or a Journey, nor twice', () => {
    for (const key of ['CI', 'GITHUB_ACTIONS', 'AI7_E2E_JOURNEY']) expect(() => installRecordingGuard(recordingGuard(), { [key]: '' })).toThrow('RECORDING_GUARD/ci-refused');
    uninstall = installRecordingGuard(recordingGuard(), {});
    expect(() => installRecordingGuard(recordingGuard(), {})).toThrow('RECORDING_GUARD/already-installed');
  });

  it('guards a service a driver starts with the preload, and leaves every other launch alone', () => {
    const probe = `const guard = globalThis[Symbol.for('ai7.manual-recording.send-observer')];
      if (guard === undefined) console.log('none'); else guard.enter({ family: 'four-provider-recording-opencode-go', case: 'unlisted', step: 'ask' }).then((slot) => console.log(slot));`;
    const started = (...args: string[]) => spawnSync(process.execPath, ['--import', './tools/recording-guard.mjs', '--eval', probe, '--', ...args],
      { encoding: 'utf8', windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
    const guarded = started('--validation-case', 'four-provider-recording-opencode-go/unlisted');
    expect([guarded.stdout.trim(), guarded.stderr.trim()]).toEqual(['null', 'RECORDING_GUARD/RECORDING_CASE_UNNAMED unlisted ask']);
    expect(started('--validation-case', 'baseline-analysis/sample1-whole-book').stdout.trim()).toBe('none');
  });
});
