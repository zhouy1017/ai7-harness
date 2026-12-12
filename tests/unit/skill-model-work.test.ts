import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { FastRoleExecutionOwner, productionFastRoleRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { SKILL_LABEL_CONTRACT, SKILL_WRITING_CONTRACTS } from '../../src/service/skill-library/writing-contract.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';

const request = { task: 'write', target: { kind: 'new' }, intent: '编写一个合成技能' } as const;
const written = { schema: 'ai7.skill-writing.result/1', status: 'complete', name: '检查', description: '合成说明', instructions: '逐项检查。' };
const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find(b => b.route === 'opencode-go')!, credentialReference: randomUUID() };
const policy = () => resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', binding, binding);
let selected: ReturnType<typeof policy>;
let bridge: SkillLibraryBridge, owner: FastRoleExecutionOwner;
let library: import('../../src/service/skill-library/library.js').SkillLibrary;
let governor: ModelRequestGovernor;
let generation: string;
let respond: () => Promise<object>;
const calls: { messages: { role: string; content: string }[]; tools?: unknown; max_tokens?: number }[] = [];

beforeEach(async () => {
  bridge = await openSkillLibraryBridge({ 'check/SKILL.md': '---\nname: check\ndescription: 合成中文简介\n---\n\nPRIVATE-BODY\n' });
  selected = policy();
  calls.length = 0;
  generation = 'first';
  respond = async () => written;
  const live = productionFastRoleRoutes({ scope: 'ordinary-production', nativeFetch: async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    const content = JSON.stringify(await respond());
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 9 } }));
  } }, () => selected, () => binding.credentialReference, { resolve: async () => 'synthetic-placeholder' }, undefined, () => generation);
  governor = new ModelRequestGovernor({ globalCapacity: 1 });
  owner = new FastRoleExecutionOwner({ requestGovernor: governor, fixture: null, live });
  library = bridge.restart();
  library.connectModel(owner);
});
afterEach(() => { vi.useRealTimers(); owner.dispose(); bridge.close(); });

const preview = () => bridge.skillLibrary<'writing-preview'>({ action: 'writing-preview', request });
it('binds the reviewed words and recipient, admits one bounded tool-free request and accounts for the answer', async () => {
  const { reviewDigest } = await preview();
  const command = { action: 'writing', workId: randomUUID(), request, reviewDigest } as const;
  expect(await bridge.skillLibrary<'writing'>({ ...command, request: { ...request, intent: '改了' } })).toMatchObject({ status: 'review-required' });
  generation = 'second';
  expect(await bridge.skillLibrary<'writing'>(command)).toMatchObject({ status: 'review-required' });
  expect(calls).toHaveLength(0);
  const confirmed = { ...command, reviewDigest: (await preview()).reviewDigest };
  expect(await bridge.skillLibrary<'writing'>(confirmed)).toMatchObject({ status: 'drafted', usage: { inputTokens: 8, outputTokens: 9 } });
  await expect(bridge.skillLibrary<'writing'>(confirmed)).rejects.toMatchObject({ code: 'SKILL_WORK_BUSY' });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.tools ?? []).toEqual([]);
  expect(calls[0]?.messages.map(m => m.role)).toEqual(['system', 'user']);
  expect(calls[0]?.messages[0]?.content).toBe(SKILL_WRITING_CONTRACTS.write.systemPrompt);
  expect(calls[0]?.max_tokens).toBeLessThanOrEqual(32768);
});

it('translates only a foreign field from the reviewed GitHub preview and leaves installation separate', async () => {
  const command = await labelCommand();
  const { previewId, reviewDigest } = command.items[0];
  await expect(bridge.skillLibrary<'translate-labels'>({ ...command, items: [{ previewId, reviewDigest: '0'.repeat(64) }] })).rejects.toMatchObject({ code: 'SKILL_GITHUB_PREVIEW_GONE' });
  await expect(bridge.skillLibrary<'translate-labels'>({ ...command, items: [{ previewId, reviewDigest, name: 'forged' } as typeof command.items[0]] })).rejects.toBeDefined();
  respond = async () => ({ items: [{ n: 1, name: '核对' }] });
  expect(await bridge.skillLibrary<'translate-labels'>(command)).toMatchObject({ status: 'translated', labels: [{ previewId, reviewDigest, nameZh: '核对' }] });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.messages.map(m => m.content)).toEqual([SKILL_LABEL_CONTRACT.systemPrompt, 'AI7 技能名称和简介\n{"items":[{"n":1,"name":"check"}]}']);
  expect(calls[0]?.tools ?? []).toEqual([]);
  expect(calls[0]?.max_tokens).toBeLessThanOrEqual(8192);
  expect(bridge.db.prepare('SELECT count(*) AS n FROM imported_skills').get()?.n).toBe(0);
});

it('rejects both requests on earlier policies and keeps the two categories separate', () => {
  for (const [kind, category] of [['skill-writing', 'editor-selected-skill-text'], ['skill-label-translation', 'github-skill-labels']] as const) {
    const rule = selected.providerProcessing.admittedRules.find(r => r.taskKinds.includes(kind))!;
    expect(rule).toMatchObject({ taskKinds: [kind], modelRole: 'Fast Interaction Role', outboundDataCategories: [category], platformTools: null, webSearchToolAllowed: false });
    expect(owner.skillRecipient(kind)).toBeTruthy();
    selected.providerProcessing.version = 'v39';
    expect(owner.skillRecipient(kind)).toBeNull();
    selected = policy();
    Object.assign(selected.providerProcessing.admittedRules.find(r => r.taskKinds.includes(kind))!, { modelRole: 'Main Editorial Role' });
    expect(owner.skillRecipient(kind)).toBeNull();
    selected = policy();
  }
});

it('reports a lost response once without issuing a retry', async () => {
  respond = async () => { throw new Error('synthetic disconnect'); };
  const { reviewDigest } = await preview();
  expect(await bridge.skillLibrary<'writing'>({ action: 'writing', request, reviewDigest, workId: randomUUID() }))
    .toMatchObject({ status: 'not-answered', outcomeUnknown: true });
  expect(calls).toHaveLength(1);
});

it.each(['cancel', 'revise'] as const)('keeps the lane open to %s while translating and cannot apply a late answer', async action => {
  const entries = [{ path: 'SKILL.md', text: '---\nname: check\ndescription: Check labels\n---\n\nCheck labels.\n' }];
  const { draftId, version } = await bridge.skillLibrary<'draft-start'>({ action: 'draft-start', entries });
  const translation = { task: 'translate', target: { kind: 'draft', draftId, version } } as const;
  const { reviewDigest } = await bridge.skillLibrary<'writing-preview'>({ action: 'writing-preview', request: translation });
  const workId = randomUUID();
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<object>();
  respond = () => { entered.resolve(); return finish.promise; };
  const answer = bridge.skillLibrary<'writing'>({ action: 'writing', workId, request: translation, reviewDigest });
  await entered.promise;
  try {
    expect(await bridge.skillLibrary<'cancel'>({ action: 'cancel', workId: randomUUID() })).toEqual({ cancelled: false });
    if (action === 'cancel') expect(await bridge.skillLibrary<'cancel'>({ action: 'cancel', workId })).toEqual({ cancelled: true });
    else await bridge.skillLibrary<'draft-revise'>({ action: 'draft-revise', draftId, version, entries: [{ path: 'SKILL.md', text: entries[0]!.text + 'Changed.' }], change: 'revise' });
  } finally { finish.resolve(written); }
  expect(await answer).toMatchObject({ status: action === 'cancel' ? 'cancelled' : 'review-required' });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.messages[0]?.content).toBe(SKILL_WRITING_CONTRACTS.translate.systemPrompt);
  expect(bridge.db.prepare('SELECT max(version) AS n FROM imported_skill_drafts').get()?.n).toBe(action === 'cancel' ? 1 : 2);
});

async function labelCommand() {
  const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', text: 'https://github.com/Synthetic/Skills', workId: randomUUID() });
  if (found.status !== 'found') throw Error(found.status);
  const result = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', findId: found.findId, directories: ['check'], workId: randomUUID() });
  if (result.status !== 'previewed') throw Error(result.status);
  const { previewId, reviewDigest } = result.previews[0]!;
  return { action: 'translate-labels', workId: randomUUID(), items: [{ previewId, reviewDigest }] } as const;
}

const writeCommand = async () => ({ action: 'writing', workId: randomUUID(), request, reviewDigest: (await preview()).reviewDigest } as const);
const wait = (workId: string) => library.run({ action: 'github-wait', workId });

it.each(['writing', 'labels'] as const)('ends %s without waiting for an uncooperative sender and ignores its late answer', async kind => {
  const command = kind === 'writing' ? await writeCommand() : await labelCommand();
  const { workId } = command;
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<object>();
  respond = () => { entered.resolve(); return finish.promise; };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  expect(library.run(command)).toEqual({ status: 'working', workId });
  await entered.promise;
  try {
    if (kind === 'writing') library.run({ action: 'cancel', workId });
    else vi.advanceTimersByTime(300_000);
    expect(wait(workId)).toMatchObject({ status: kind === 'writing' ? 'cancelled' : 'not-answered', outcomeUnknown: true });
    expect(() => library.run(command)).toThrow();
    await vi.waitFor(() => expect(governor.snapshot().inFlight).toBe(0));
    const next = await writeCommand();
    expect(library.run(next)).toMatchObject({ status: 'working' });
    library.run({ action: 'cancel', workId: next.workId });
    expect(wait(next.workId)).toMatchObject({ status: 'cancelled', outcomeUnknown: false });
  } finally { finish.resolve(written); }
  await governor.whenIdle();
  expect(calls).toHaveLength(1);
  expect(bridge.db.prepare('SELECT count(*) AS n FROM imported_skill_drafts').get()?.n).toBe(0);
});

it('expires an answer main never collected and retains only the reported usage', async () => {
  const command = await writeCommand();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  library.run(command);
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  await governor.whenIdle();
  await new Promise(resolve => setImmediate(resolve));
  vi.advanceTimersByTime(300_000);
  expect(wait(command.workId)).toMatchObject({ status: 'not-answered', usage: { inputTokens: 8, outputTokens: 9 } });
  expect(bridge.db.prepare('SELECT count(*) AS n FROM imported_skill_drafts').get()?.n).toBe(0);
});

it.each(['recipient', 'source', 'preview'])('rechecks the %s after waiting for a request permit', async change => {
  const entries = [{ path: 'SKILL.md', text: '---\nname: check\ndescription: Check labels\n---\n\nCheck labels.' }];
  const { draftId, version } = await bridge.skillLibrary<'draft-start'>({ action: 'draft-start', entries });
  const edit = { ...request, target: { kind: 'draft', draftId, version } } as const;
  const { reviewDigest } = await bridge.skillLibrary<'writing-preview'>({ action: 'writing-preview', request: edit });
  const holder = governor.registerProducer({ key: 'hold', kind: 'fast-role', lane: 'foreground' });
  const permit = await governor.acquire(holder, new AbortController().signal);
  const labels = change === 'preview' ? await labelCommand() : null;
  const answer = labels ? bridge.skillLibrary<'translate-labels'>(labels)
    : bridge.skillLibrary<'writing'>({ action: 'writing', request: edit, reviewDigest, workId: randomUUID() });
  try {
    await vi.waitFor(() => expect(governor.snapshot().waiting).toBe(1));
    if (change === 'recipient') generation = 'second';
    else if (labels) {
      const installed = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(),
        items: [{ ...labels.items[0], use: null }] });
      expect(installed.status).toBe('installed');
    } else library.run({ action: 'draft-discard', draftId, version });
  } finally { permit.release(); governor.unregisterProducer(holder); }
  expect(await answer).toMatchObject(labels ? { status: 'not-answered', outcomeUnknown: false } : { status: 'review-required' });
  expect(calls).toHaveLength(0);
});
