import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountLearningManagement, type LearningManagementApi } from '../../src/renderer/learning-management.js';
import {
  DEFAULT_LEARNING_BUDGET, LEARNING_OFFER_UNAVAILABLE, LEARNING_QUEUE_STATUS, LEARNING_RENEWAL_NOTE, MEMORY_ACTION_DONE, MEMORY_ACTION_EFFECTS, MEMORY_STATUS,
  learningQueueFacts, learningQueueSentence, memoryActionLabel, memoryActions, memoryBasisLine, memoryOriginLabel,
} from '../../src/renderer/learning-management-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { BackgroundLearningMemoryState, BackgroundLearningMemoryVersion, LearningQueueProjection } from '../../src/shared/protocol/learning.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

// Issue #1768 S4: 质量与学习 › 自动学习 over synthetic records. No service, no model: the API here is a recording stand-in.

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(false); });
afterEach(() => { setTechnicalLayerVisible(true); restore(); });
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
function host(): HTMLElement { const root = document.createElement('main'); miniDocument.body.append(root as unknown as MiniElement); return root; }
const press = (root: Element, name: string): HTMLButtonElement => root.querySelector<HTMLButtonElement>(`[data-learning-manage="${name}"]`)!;
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const BOOK = uuid(900);
const DISCLOSURE = '开启后，AI7 会在空闲时把本机的学习内容发送给所选模型整理，并自动启用证据足够的审阅偏好。';
const queue = (over: Partial<LearningQueueProjection> = {}): LearningQueueProjection => ({
  state: 'awaiting-authorization', blockedBy: null, offer: { digest: 'd'.repeat(64), disclosure: DISCLOSURE }, controlEntries: 4, grant: null,
  queued: 0, incomplete: 0, held: 0, outcomeUnknown: 0, nextEligibleAt: null, currentRunId: null, recentPasses: [], ...over,
});
const rule = (n: number, state: BackgroundLearningMemoryState = 'active', over: Partial<BackgroundLearningMemoryVersion> = {}): BackgroundLearningMemoryVersion => ({
  schema: 'ai7.global-editorial-memory/3', itemId: uuid(n), versionId: uuid(n + 1000), ordinal: 1, previousVersionId: null, operationalScope: 'ordinary-production',
  rule: `合成规则 ${n}`, conditions: [], exceptions: [], editorialDimension: 'typos-and-usage', scope: { kind: 'house' }, origin: 'automatic', state,
  basis: { kind: 'behaviour', independentEvents: 5, eligibleBooks: 2 }, evidence: [], synthesisRunId: null, recordedAt: '2026-12-01T08:00:00.000Z', ...over,
});

function setup(options: { queue?: LearningQueueProjection; rules?: BackgroundLearningMemoryVersion[]; excluded?: Array<{ bookId: string; title: string }> } = {}) {
  const state = { queue: options.queue ?? queue(), rules: options.rules ?? [], excluded: options.excluded ?? [] };
  const api = {
    inspectLearningQueue: vi.fn(async () => state.queue),
    authorizeBackgroundLearning: vi.fn(async (input: Parameters<LearningManagementApi['authorizeBackgroundLearning']>[0]) =>
      (state.queue = queue({ state: 'waiting', controlEntries: input.expectedEntries + 1, grant: { budget: input.budget, passesUsed: 0, reservedTokens: 0 } }))),
    inspectBackgroundLearningMemory: vi.fn(async (input: Parameters<LearningManagementApi['inspectBackgroundLearningMemory']>[0]) => {
      const listed = state.rules.filter((entry) => input.state === undefined || entry.state === input.state);
      const start = input.after === undefined ? 0 : listed.findIndex((entry) => entry.itemId === input.after) + 1;
      return { items: listed.slice(start, start + 2), nextCursor: start + 2 < listed.length ? listed[start + 1]!.itemId : null };
    }),
    inspectBackgroundLearningMemoryHistory: vi.fn(async (input: Parameters<LearningManagementApi['inspectBackgroundLearningMemoryHistory']>[0]) => {
      const before = input.beforeOrdinal ?? 5;
      return { versions: [before - 1, before - 2].filter((ordinal) => ordinal >= 1).map((ordinal) => rule(1, ordinal === 4 ? 'inactive' : 'active', { ordinal, rule: `合成规则 1 第 ${ordinal} 版` })),
        nextBeforeOrdinal: before - 2 > 1 ? before - 2 : null };
    }),
    changeBackgroundLearningMemory: vi.fn(async (input: Parameters<LearningManagementApi['changeBackgroundLearningMemory']>[0]) => {
      const next = { edit: 'active', restore: 'active', deactivate: 'inactive', freeze: 'frozen', retire: 'retired' } as const;
      state.rules = state.rules.map((entry) => entry.itemId !== input.itemId ? entry : { ...entry, versionId: uuid(7000 + entry.ordinal), ordinal: entry.ordinal + 1, state: next[input.action],
        origin: 'editor', basis: { kind: 'editor-action', actionId: uuid(8000) }, ...(input.action === 'edit' ? { rule: input.rule, conditions: input.conditions, exceptions: input.exceptions } : {}) });
      return state.rules.find((entry) => entry.itemId === input.itemId)!;
    }),
    changeEditorialLearning: vi.fn(async (input: Parameters<LearningManagementApi['changeEditorialLearning']>[0]) => {
      if (input.kind === 'switch') state.queue = queue({ state: input.enabled ? 'awaiting-authorization' : 'disabled', controlEntries: state.queue.controlEntries + 1 });
      if (input.kind === 'book') state.excluded = input.excluded ? [...state.excluded, { bookId: input.bookId, title: '合成之书' }] : state.excluded.filter((book) => book.bookId !== input.bookId);
      return {} as never;
    }),
    inspectEditorialLearning: vi.fn(async () => ({ excludedBooks: state.excluded, excludedMaterials: [], nextExclusionOffset: null }) as never),
    inspectGlobalAgent: vi.fn(async () => ({ books: [{ bookId: BOOK, title: '合成之书' }], categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语' }] }) as never),
  } satisfies LearningManagementApi;
  return { api, state };
}
async function mount(options: Parameters<typeof setup>[0] = {}) {
  const made = setup(options); const root = host(); const changed = vi.fn();
  const surface = mountLearningManagement({ root, api: made.api, changed });
  await surface.load();
  return { ...made, root, changed, surface, text: () => root.textContent ?? '', status: () => root.querySelector('.learning-management-status')!.textContent };
}

describe('the renewed grant', () => {
  it('offers one action under the service\'s own terms and grants it once, with the offer and the budget it showed', async () => {
    const { api, root, changed, text, status } = await mount({ queue: queue({ queued: 3 }) });
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-state')).toBe('awaiting-authorization');
    expect(root.querySelector('[data-learning-terms]')!.textContent).toContain(DISCLOSURE);
    expect(text()).toContain(LEARNING_RENEWAL_NOTE);
    expect(text()).toContain('已在本机收集 3 条，尚未整理。');
    expect(Array.from(root.querySelectorAll('[data-learning-queue] button'), (node) => node.textContent)).toEqual(['开启自动学习']);
    const grant = press(root, 'authorize'); grant.click(); grant.click(); await settle();
    expect(api.authorizeBackgroundLearning).toHaveBeenCalledOnce();
    expect(api.authorizeBackgroundLearning).toHaveBeenCalledWith({ expectedEntries: 4, offerDigest: 'd'.repeat(64), budget: DEFAULT_LEARNING_BUDGET });
    expect(status()).toBe(LEARNING_QUEUE_STATUS.authorized);
    expect(changed).toHaveBeenCalledOnce();
    // Granted: nothing asks again, and what remains is the pause and the note that points at the real off switch.
    expect(root.querySelector('[data-learning-terms]')).toBeNull();
    expect(Array.from(root.querySelectorAll('[data-learning-queue] button'), (node) => node.textContent)).toEqual(['暂停自动学习', '重新读取']);
    expect(text()).toContain('请关闭下面的「本机学习」');
    expect(document.activeElement?.textContent).toBe('自动学习');
  });

  it('pauses by ending the grant at the entry count it read, leaving learning itself on', async () => {
    const { api, root, changed, status } = await mount({ queue: queue({ state: 'waiting', controlEntries: 9, grant: { budget: DEFAULT_LEARNING_BUDGET, passesUsed: 2, reservedTokens: 40_000 } }) });
    expect(root.textContent).toContain('这次开启后已整理 2 / 100 次，已预留用量 40,000 / 2,000,000。');
    press(root, 'pause').click(); await settle();
    expect(api.changeEditorialLearning).toHaveBeenCalledWith({ kind: 'switch', enabled: true, expectedEntries: 9 });
    expect(status()).toBe(LEARNING_QUEUE_STATUS.paused);
    expect(changed).toHaveBeenCalledOnce();
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-state')).toBe('awaiting-authorization');
  });

  it('offers nothing to grant while no offer exists, and says why in the editor\'s words', async () => {
    const { root, text } = await mount({ queue: queue({ offer: null, queued: 2 }) });
    expect(root.querySelector('[data-learning-unavailable]')!.textContent).toBe(LEARNING_OFFER_UNAVAILABLE);
    expect(root.querySelectorAll('[data-learning-queue] button')).toHaveLength(0);
    expect(text()).not.toMatch(/tokens|[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{64}/iu);
  });

  it('shows a learning that is off as off, with no grant on offer', async () => {
    const { root, text } = await mount({ queue: queue({ state: 'disabled' }) });
    expect(text()).toContain(learningQueueSentence({ state: 'disabled', blockedBy: null }));
    expect(root.querySelector('[data-learning-terms]')!.textContent).toContain(DISCLOSURE);
    expect(root.querySelector('[data-learning-terms]')!.textContent).toContain('开启自动学习会把它一并打开');
    expect(text()).not.toContain('请关闭下面的「本机学习」');
  });

  it('continues a spent grant with the budget it had, and never offers to send an unknown outcome again', async () => {
    const budget = { maxPasses: 7, totalTokens: 70_000, perPassTokens: 10_000 };
    const { api, root, text } = await mount({ queue: queue({ state: 'blocked', blockedBy: 'budget', grant: { budget, passesUsed: 7, reservedTokens: 70_000 }, outcomeUnknown: 1,
      recentPasses: [{ runId: uuid(77), state: 'outcome-unknown', tokensUsed: null }, { runId: uuid(78), state: 'completed', tokensUsed: 1200 }] }) });
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-blocked')).toBe('budget');
    expect(text()).toContain('发送结果不确定：1 条。AI7 不会自动重发。');
    expect(text()).toContain('状态待确认');
    expect(text()).not.toContain(uuid(77));
    expect(Array.from(root.querySelectorAll('[data-learning-queue] button'), (node) => node.textContent)).toEqual(['继续自动学习', '暂停自动学习', '重新读取']);
    // 重新读取 only reads: nothing is granted, sent or changed by it.
    press(root, 'refresh').click(); await settle();
    expect(api.inspectLearningQueue).toHaveBeenCalledTimes(2);
    expect(api.authorizeBackgroundLearning).not.toHaveBeenCalled();
    expect(api.changeEditorialLearning).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe('重新读取');
    press(root, 'authorize').click(); await settle();
    expect(api.authorizeBackgroundLearning).toHaveBeenCalledWith({ expectedEntries: 4, offerDigest: 'd'.repeat(64), budget });
  });

  it('reads again and says so when the offer changed under the editor, without granting', async () => {
    const { api, root, changed, status } = await mount();
    api.authorizeBackgroundLearning.mockRejectedValueOnce(refusal('LEARNING_OFFER_CHANGED', '自动学习的模型或范围已经变化，请重新查看并确认。'));
    press(root, 'authorize').click(); await settle();
    expect(status()).toBe('自动学习的模型或范围已经变化，请重新查看并确认。');
    expect(api.inspectLearningQueue).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    expect(press(root, 'authorize').disabled).toBe(false);
  });

  it('keeps the rest of the section when the queue cannot be read', async () => {
    const made = setup({ rules: [rule(1)] }); made.api.inspectLearningQueue.mockRejectedValue(new Error('synthetic'));
    const root = host(); await mountLearningManagement({ root, api: made.api }).load();
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-state')).toBe('unavailable');
    expect(root.textContent).toContain(LEARNING_QUEUE_STATUS.unavailable);
    expect(root.querySelectorAll('[data-background-memory]')).toHaveLength(1);
  });
});

describe('the rules background learning formed', () => {
  it('shows a rule with its conditions, exceptions, origin, scope, basis and evidence, and no identifier outside the developer layer', async () => {
    const shown = rule(1, 'active', { conditions: ['仅限正文'], exceptions: ['引文除外'], scope: { kind: 'book', bookId: BOOK },
      evidence: [{ eventKey: 'a'.repeat(64), version: 1, weight: 'supporting' }, { eventKey: 'b'.repeat(64), version: 1, weight: 'opposing' }] });
    const { root, text } = await mount({ rules: [shown] });
    const row = root.querySelector(`[data-background-memory="${shown.itemId}"]`)!;
    expect(row.getAttribute('data-memory-state')).toBe('active');
    for (const words of ['合成规则 1', '适用条件：仅限正文', '例外：引文除外', '错别字与规范用语', '《合成之书》', 'AI 归纳 · 自动启用', '依据：5 次相互独立的编辑决定。', '支持 1 条 · 反对 1 条', '已启用']) expect(row.textContent).toContain(words);
    expect(text()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{64}/iu);
    setTechnicalLayerVisible(true);
    const developer = host(); await mountLearningManagement({ root: developer, api: setup({ rules: [shown] }).api }).load();
    expect(developer.textContent).toContain(shown.itemId);
  });

  it('filters by state and pages forward and back by the service\'s cursor, one page at a time', async () => {
    const { api, root } = await mount({ rules: [rule(1), rule(2), rule(3), rule(4, 'held')] });
    const listed = () => Array.from(root.querySelectorAll('[data-background-memory]'), (node) => node.getAttribute('data-background-memory'));
    expect(api.inspectBackgroundLearningMemory).toHaveBeenLastCalledWith({});
    expect(listed()).toEqual([uuid(1), uuid(2)]);
    expect(root.querySelector('[data-learning-manage="rules-previous"]')).toBeNull();
    press(root, 'rules-next').click(); await settle();
    expect(api.inspectBackgroundLearningMemory).toHaveBeenLastCalledWith({ after: uuid(2) });
    expect(listed()).toEqual([uuid(3), uuid(4)]);
    expect(root.querySelector('[data-learning-manage="rules-next"]')).toBeNull();
    press(root, 'rules-previous').click(); await settle();
    expect(api.inspectBackgroundLearningMemory).toHaveBeenLastCalledWith({});
    expect(listed()).toEqual([uuid(1), uuid(2)]);
    root.querySelector<HTMLButtonElement>('[data-filter-value="held"]')!.click(); await settle();
    expect(api.inspectBackgroundLearningMemory).toHaveBeenLastCalledWith({ state: 'held' });
    expect(listed()).toEqual([uuid(4)]);
    root.querySelector<HTMLButtonElement>('[data-filter-value="retired"]')!.click(); await settle();
    expect(root.querySelector('[data-learning-empty]')!.textContent).toBe(MEMORY_STATUS.noneMatch);
  });

  it('says there is nothing yet when there is nothing', async () => {
    const { root } = await mount();
    expect(root.querySelector('[data-learning-empty]')!.textContent).toBe(MEMORY_STATUS.empty);
  });

  it('offers exactly the transitions the service takes for each state', () => {
    expect(memoryActions('active')).toEqual(['edit', 'deactivate', 'freeze', 'retire']);
    expect(memoryActions('held')).toEqual(['edit', 'deactivate', 'freeze', 'retire']);
    expect(memoryActions('conflict')).toEqual(['edit', 'deactivate', 'freeze', 'retire']);
    expect(memoryActions('inactive')).toEqual(['restore', 'edit', 'freeze', 'retire']);
    expect(memoryActions('frozen')).toEqual(['restore', 'edit', 'retire']);
    expect(memoryActions('retired')).toEqual(['restore']);
    expect(memoryActionLabel('edit', 'held')).toBe('修改并启用');
  });

  it('deactivates and restores at the version it read, and marks the result as the editor\'s', async () => {
    const { api, root, status } = await mount({ rules: [rule(1)] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    press(row(), 'deactivate').click(); press(row(), 'deactivate').click(); await settle();
    expect(api.changeBackgroundLearningMemory).toHaveBeenCalledOnce();
    expect(api.changeBackgroundLearningMemory).toHaveBeenCalledWith({ itemId: uuid(1), expectedVersionId: uuid(1001), action: 'deactivate' });
    expect(status()).toBe(MEMORY_ACTION_DONE.deactivate);
    expect(row().getAttribute('data-memory-state')).toBe('inactive');
    expect(row().textContent).toContain('你改动过');
    expect(row().textContent).toContain('依据：你在这里的改动。');
    press(row(), 'restore').click(); await settle();
    expect(api.changeBackgroundLearningMemory).toHaveBeenLastCalledWith({ itemId: uuid(1), expectedVersionId: uuid(7001), action: 'restore' });
    expect(row().getAttribute('data-memory-state')).toBe('active');
  });

  it('asks before freezing or deleting, says that history stays, and sends nothing on cancel', async () => {
    const { api, root, status } = await mount({ rules: [rule(1)] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    press(row(), 'retire').click();
    expect(row().querySelector('.learning-rule-confirm')!.textContent).toContain('它的历史记录仍然保留');
    expect(document.activeElement?.textContent).toBe('取消');
    press(row(), 'cancel').click();
    expect(row().querySelector('.learning-rule-confirm')).toBeNull();
    expect(api.changeBackgroundLearningMemory).not.toHaveBeenCalled();
    press(row(), 'freeze').click();
    expect(row().querySelector('.learning-rule-confirm')!.textContent).toContain(MEMORY_ACTION_EFFECTS.freeze);
    press(row(), 'confirm').click(); await settle();
    expect(api.changeBackgroundLearningMemory).toHaveBeenLastCalledWith({ itemId: uuid(1), expectedVersionId: uuid(1001), action: 'freeze' });
    press(row(), 'retire').click(); press(row(), 'confirm').click(); await settle();
    expect(api.changeBackgroundLearningMemory).toHaveBeenLastCalledWith({ itemId: uuid(1), expectedVersionId: uuid(7001), action: 'retire' });
    expect(status()).toBe(MEMORY_ACTION_DONE.retire);
    // A deleted rule stays listed with its history, and can only be restored.
    expect(Array.from(row().querySelectorAll('.learning-rule-actions button'), (node) => node.textContent)).toEqual(['恢复启用', '查看历史']);
    // A restore the service will not carry is said as that, and the rule stays deleted.
    api.changeBackgroundLearningMemory.mockRejectedValueOnce(refusal('LEARNING_INPUT_INVALID', '记忆包含原文或来源已不再适用。'));
    press(row(), 'restore').click(); await settle();
    expect(status()).toBe(MEMORY_STATUS.restoreUnfit);
    expect(row().getAttribute('data-memory-state')).toBe('retired');
  });

  it('edits the rule, its conditions and its exceptions in the row', async () => {
    const { api, root, status } = await mount({ rules: [rule(1, 'held', { conditions: ['旧条件'] })] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    press(row(), 'edit').click();
    const field = (name: string) => row().querySelector<HTMLTextAreaElement>(`[data-memory-field="${name}"]`)!;
    expect(field('rule').value).toBe('合成规则 1');
    expect(field('conditions').value).toBe('旧条件');
    const type = (name: string, value: string) => { field(name).value = value; (field(name) as unknown as MiniElement).dispatchEvent({ type: 'input' }); };
    type('rule', ' 合成规则 改 '); type('conditions', '条件甲\n\n 条件乙 '); type('exceptions', '');
    (row().querySelector('[data-memory-edit]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await settle();
    expect(api.changeBackgroundLearningMemory).toHaveBeenCalledWith({ itemId: uuid(1), expectedVersionId: uuid(1001), action: 'edit', rule: '合成规则 改', conditions: ['条件甲', '条件乙'], exceptions: [] });
    expect(status()).toBe(MEMORY_ACTION_DONE.edit);
    expect(row().querySelector('[data-memory-edit]')).toBeNull();
    expect(row().getAttribute('data-memory-state')).toBe('active');
  });

  it('reads again when the version moved, and keeps what the editor wrote when an edit is refused', async () => {
    const { api, root, state, status } = await mount({ rules: [rule(1)] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    api.changeBackgroundLearningMemory.mockImplementationOnce(async () => { state.rules = [rule(1, 'conflict', { versionId: uuid(5000), ordinal: 2, basis: { kind: 'conflict', reason: '存在有效反例。' } })]; throw refusal('LEARNING_INPUT_INVALID', '记忆版本已经改变。'); });
    press(row(), 'deactivate').click(); await settle();
    expect(status()).toBe(MEMORY_STATUS.stale);
    expect(row().getAttribute('data-memory-state')).toBe('conflict');
    expect(row().textContent).toContain('说明：存在有效反例。');
    press(row(), 'edit').click();
    const input = row().querySelector<HTMLTextAreaElement>('[data-memory-field="rule"]')!;
    input.value = '合成规则 新写法'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    api.changeBackgroundLearningMemory.mockRejectedValueOnce(refusal('SERVICE_REQUEST_FAILED', '服务请求失败。'));
    (row().querySelector('[data-memory-edit]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await settle();
    expect(api.changeBackgroundLearningMemory).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersionId: uuid(5000), action: 'edit' }));
    expect(row().querySelector<HTMLTextAreaElement>('[data-memory-field="rule"]')!.value).toBe('合成规则 新写法');
    expect(row().querySelector('[role="alert"]')!.textContent).toBe(MEMORY_STATUS.editRefused);
    expect(document.activeElement).toBe(row().querySelector('[data-memory-field="rule"]'));
    // The same code at an unmoved version is the wording or its sources, not a stale record.
    api.changeBackgroundLearningMemory.mockRejectedValueOnce(refusal('LEARNING_INPUT_INVALID', '记忆包含原文或来源已不再适用。'));
    (row().querySelector('[data-memory-edit]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await settle();
    expect(row().querySelector('[role="alert"]')!.textContent).toBe(MEMORY_STATUS.editUnfit);
    expect(row().querySelector<HTMLTextAreaElement>('[data-memory-field="rule"]')!.value).toBe('合成规则 新写法');
    expect(root.textContent).not.toContain('记忆');
  });

  it('pages a rule\'s history back and forward by ordinal', async () => {
    const { api, root } = await mount({ rules: [rule(1)] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    const versions = () => Array.from(row().querySelectorAll('[data-memory-version]'), (node) => node.getAttribute('data-memory-version'));
    press(row(), 'history').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1) });
    expect(versions()).toEqual(['4', '3']);
    expect(row().querySelector('[data-memory-history]')!.textContent).toContain('当时的内容：合成规则 1 第 4 版');
    expect(row().querySelector('[data-memory-history]')!.textContent).toContain('已停用');
    press(row(), 'history-earlier').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1), beforeOrdinal: 3 });
    expect(versions()).toEqual(['2', '1']);
    expect(row().querySelector('[data-learning-manage="history-earlier"]')).toBeNull();
    press(row(), 'history-newer').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1) });
    expect(versions()).toEqual(['4', '3']);
    press(row(), 'history-close').click();
    expect(row().querySelector('[data-memory-history]')).toBeNull();
  });
});

describe('the Books left out of learning', () => {
  it('excludes a Book the editor chooses and restores it, at the entry count it read', async () => {
    const { api, root, changed } = await mount();
    const block = () => root.querySelector('[data-learning-exclusions]')!;
    // Closed, the block has read nothing; opening it reads once.
    expect(api.inspectEditorialLearning).not.toHaveBeenCalled();
    expect(block().getAttribute('data-exclusions-state')).toBe('unread');
    (block() as HTMLDetailsElement).open = true; (block() as unknown as MiniElement).dispatchEvent({ type: 'toggle' }); await settle();
    expect(api.inspectEditorialLearning).toHaveBeenCalledOnce();
    expect(block().getAttribute('data-exclusions-state')).toBe('ready');
    expect((block() as HTMLDetailsElement).open).toBe(true);
    expect(press(block(), 'exclude-book').disabled).toBe(true);
    const choice = block().querySelector('select')!;
    choice.value = BOOK; (choice as unknown as MiniElement).dispatchEvent({ type: 'change' });
    press(block(), 'exclude-book').click(); await settle();
    expect(api.changeEditorialLearning).toHaveBeenLastCalledWith({ kind: 'book', bookId: BOOK, excluded: true, expectedEntries: 4 });
    expect(block().querySelector(`[data-excluded-book="${BOOK}"]`)!.textContent).toContain('《合成之书》');
    press(block(), 'restore-book').click(); await settle();
    expect(api.changeEditorialLearning).toHaveBeenLastCalledWith({ kind: 'book', bookId: BOOK, excluded: false, expectedEntries: 4 });
    expect(block().querySelector('[data-excluded-book]')).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('the words', () => {
  it('never call an automatic rule the editor\'s decision', () => {
    expect(memoryOriginLabel({ origin: 'automatic', state: 'active' })).toBe('AI 归纳 · 自动启用');
    expect(memoryOriginLabel({ origin: 'automatic', state: 'held' })).toBe('AI 归纳');
    expect(memoryOriginLabel({ origin: 'editor', state: 'active' })).toBe('你改动过');
    expect(memoryBasisLine({ scope: { kind: 'house' }, basis: { kind: 'behaviour', independentEvents: 5, eligibleBooks: 2 } })).toBe('依据：5 次相互独立的编辑决定，来自 2 本书。');
  });

  it('say what waits without a count of nothing', () => {
    expect(learningQueueFacts({ state: 'waiting', queued: 0, incomplete: 0, held: 0, outcomeUnknown: 0 })).toEqual([]);
    expect(learningQueueFacts({ state: 'waiting', queued: 2, incomplete: 1, held: 1, outcomeUnknown: 0 })).toEqual(['等待整理：2 条。', '讨论还没结束：1 条，等你作出最后决定后再整理。', '暂缓：1 条。']);
  });
});
