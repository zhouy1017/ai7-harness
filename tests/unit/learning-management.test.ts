import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountLearningManagement, type LearningManagementApi } from '../../src/renderer/learning-management.js';
import {
  DEFAULT_LEARNING_BUDGET, LEARNING_BUDGET_LABELS, LEARNING_OFFER_UNAVAILABLE, LEARNING_QUEUE_STATUS, LEARNING_RENEWAL_NOTE, LEARNING_REPLACES_PRIOR_NOTE,
  MEMORY_ACTION_DONE, MEMORY_ACTION_EFFECTS, MEMORY_STATUS,
  learningQueueFacts, learningQueueSentence, memoryActionLabel, memoryActions, memoryBasisLine, memoryLastReviewLine, memoryOriginLabel, readLearningBudget, startingLearningBudget,
} from '../../src/renderer/learning-management-labels.js';
import { mountReviewPreferences } from '../../src/renderer/knowledge-base-memory.js';
import type { EditorialLearningProjection, RendererApi } from '../../src/shared/protocol.js';
import { localInstantLabel } from '../../src/renderer/plan-preview-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { LEARNING_MEMORY_REFUSALS, type BackgroundLearningMemoryState, type BackgroundLearningMemoryVersion, type LearningCurationBudget, type LearningMemoryProvenance,
  type LearningMemorySource, type LearningPassStatus, type LearningQueueProjection } from '../../src/shared/protocol/learning.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

// Issue #1768 S4: 质量与学习 › 自动学习 over synthetic records. No service, no model: the API here is a recording stand-in.

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(false); });
afterEach(() => { setTechnicalLayerVisible(true); restore(); });
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
function host(): HTMLElement { const root = document.createElement('main'); miniDocument.body.append(root as unknown as MiniElement); return root; }
const press = (root: Element, name: string): HTMLButtonElement => root.querySelector<HTMLButtonElement>(`[data-learning-manage="${name}"]`)!;
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });
const pass = (n: number, outcome: LearningPassStatus['outcome'], over: Partial<LearningPassStatus> = {}): LearningPassStatus =>
  ({ runId: uuid(n), outcome, events: 1, startedAt: '2026-12-02T08:00:00.000Z', reservedTokens: 20_000, usedTokens: null, automaticRetry: false, ...over });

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

type Budget = LearningCurationBudget;
const AT = '2026-12-01T08:00:00.000Z';
const counted = (group: number, over: Partial<Extract<LearningMemorySource, { standing: 'counted' }>> = {}): LearningMemorySource => ({
  origin: 'decision', weight: 'supporting', standing: 'counted', independentGroup: group, eligibility: 'house', recordedAt: AT,
  book: { bookId: BOOK, title: '合成之书' }, decision: 'accepted', explicit: null, entrance: null, ...over });
const MATERIAL_KEY = 'synthetic-material-key-not-for-display';
const SIGNAL_ID = uuid(4242);
/** What the stand-in service says a version rests on: `page` sources at a time, counted and grouped as the real one does. */
function provenanceFrom(version: BackgroundLearningMemoryVersion, all: readonly LearningMemorySource[], offset = 0, page = 2): LearningMemoryProvenance {
  const groups = new Map<number, LearningMemorySource[]>();
  for (const source of all) if (source.standing === 'counted') groups.set(source.independentGroup, [...(groups.get(source.independentGroup) ?? []), source]);
  const opposing = [...groups.values()].filter((entries) => entries.some((entry) => entry.weight === 'opposing')).length;
  return { itemId: version.itemId, versionId: version.versionId, observations: all.length, counted: all.filter((source) => source.standing === 'counted').length,
    independent: { supporting: groups.size - opposing, opposing, books: groups.size === 0 ? 0 : 1 }, sources: all.slice(offset, offset + page),
    nextSourceOffset: offset + page < all.length ? offset + page : null };
}
function setup(options: { queue?: LearningQueueProjection; rules?: BackgroundLearningMemoryVersion[]; excluded?: Array<{ bookId: string; title: string }>; prior?: Budget | null;
  sources?: readonly LearningMemorySource[] } = {}) {
  /** `sources`: what every listed version rests on, in the order the service gives them. */
  const state = { queue: options.queue ?? queue(), rules: options.rules ?? [], excluded: options.excluded ?? [], sources: options.sources ?? [] };
  const api = {
    inspectLearningQueue: vi.fn(async () => state.queue),
    authorizeBackgroundLearning: vi.fn(async (input: Parameters<LearningManagementApi['authorizeBackgroundLearning']>[0]) =>
      (state.queue = queue({ state: 'waiting', controlEntries: input.expectedEntries + 1, grant: { budget: input.budget, passesUsed: 0, reservedTokens: 0 } }))),
    inspectBackgroundLearningMemory: vi.fn(async (input: Parameters<LearningManagementApi['inspectBackgroundLearningMemory']>[0]) => {
      const listed = state.rules.filter((entry) => input.state === undefined || entry.state === input.state);
      const start = input.after === undefined ? 0 : listed.findIndex((entry) => entry.itemId === input.after) + 1;
      const items = listed.slice(start, start + 2);
      return { items, nextCursor: start + 2 < listed.length ? listed[start + 1]!.itemId : null, provenance: items.map((entry) => provenanceFrom(entry, state.sources)) };
    }),
    inspectBackgroundLearningMemoryHistory: vi.fn(async (input: Parameters<LearningManagementApi['inspectBackgroundLearningMemoryHistory']>[0]) => {
      // With `sourceOffset`: only the one version just below the cursor, with its sources from there on.
      if (input.sourceOffset !== undefined) {
        const exact = state.rules.filter((entry) => entry.itemId === input.itemId && entry.ordinal === input.beforeOrdinal! - 1);
        return { versions: exact, nextBeforeOrdinal: null, provenance: exact.map((entry) => provenanceFrom(entry, state.sources, input.sourceOffset)) };
      }
      const before = input.beforeOrdinal ?? 5;
      const versions = [before - 1, before - 2].filter((ordinal) => ordinal >= 1).map((ordinal) => rule(1, ordinal === 4 ? 'inactive' : 'active',
        { ordinal, versionId: uuid(2000 + ordinal), rule: `合成规则 1 第 ${ordinal} 版` }));
      return { versions, nextBeforeOrdinal: before - 2 > 1 ? before - 2 : null,
        provenance: versions.map((entry) => provenanceFrom(entry, entry.ordinal === 4 ? [counted(1), counted(1, { origin: 'manual', decision: null })] : [])) };
    }),
    changeBackgroundLearningMemory: vi.fn(async (input: Parameters<LearningManagementApi['changeBackgroundLearningMemory']>[0]) => {
      const next = { edit: 'active', restore: 'active', deactivate: 'inactive', freeze: 'frozen', retire: 'retired' } as const;
      state.rules = state.rules.map((entry) => entry.itemId !== input.itemId ? entry : { ...entry, versionId: uuid(7000 + entry.ordinal), ordinal: entry.ordinal + 1, state: next[input.action],
        origin: 'editor', basis: { kind: 'editor-action', actionId: uuid(8000) }, ...(input.action === 'edit' ? { rule: input.rule, conditions: input.conditions, exceptions: input.exceptions } : {}) });
      return state.rules.find((entry) => entry.itemId === input.itemId)!;
    }),
    changeEditorialLearning: vi.fn(async (input: Parameters<LearningManagementApi['changeEditorialLearning']>[0]) => {
      if (input.kind === 'switch') state.queue = queue({ state: input.enabled ? 'awaiting-authorization' : 'disabled', controlEntries: state.queue.controlEntries + 1 });
      if (input.kind === 'material') state.sources = state.sources.map((source) => source.standing === 'counted' && source.entrance?.kind === 'signal' && source.entrance.signalId === input.signalId
        ? { origin: source.origin, weight: source.weight, standing: 'unavailable', reason: 'excluded' } : source);
      if (input.kind === 'book') state.excluded = input.excluded ? [...state.excluded, { bookId: input.bookId, title: '合成之书' }] : state.excluded.filter((book) => book.bookId !== input.bookId);
      return {} as never;
    }),
    inspectEditorialLearning: vi.fn(async () => ({ excludedBooks: state.excluded, excludedMaterials: [], nextExclusionOffset: null }) as never),
    inspectGlobalAgent: vi.fn(async () => ({ books: [{ bookId: BOOK, title: '合成之书' }], categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语' }] }) as never),
  } satisfies LearningManagementApi;
  return { api, state };
}
async function mount(options: Parameters<typeof setup>[0] = {}) {
  const made = setup(options); const root = host(); const changed = vi.fn(); const openMaterial = vi.fn();
  const surface = mountLearningManagement({ root, api: made.api, changed, prior: () => options.prior ?? null, openMaterial });
  await surface.load();
  return { ...made, root, changed, openMaterial, surface, text: () => root.textContent ?? '', status: () => root.querySelector('.learning-management-status')!.textContent };
}

describe('the renewed grant', () => {
  it('offers one action under the service\'s own terms and grants it once, with the offer and the budget it showed', async () => {
    const { api, root, changed, text, status } = await mount({ queue: queue({ queued: 3 }) });
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-state')).toBe('awaiting-authorization');
    expect(root.querySelector('[data-learning-terms]')!.textContent).toContain(DISCLOSURE);
    expect(text()).toContain(LEARNING_RENEWAL_NOTE);
    expect(text()).toContain('自动学习还没有开启：现在不会发送学习内容，也不会自动启用任何审阅偏好。');
    expect(text()).toContain('已在本机收集 3 条，尚未整理。');
    // All three limits stand above the one action, at the defaults the earlier consent always offered.
    expect(DEFAULT_LEARNING_BUDGET).toEqual({ maxPasses: 3, totalTokens: 60_000, perPassTokens: 20_000 });
    expect(root.querySelector('[data-learning-budget]')!.textContent).toBe('这次开启的上限：最多整理 3 次，总用量不超过 60,000，每次整理不超过 20,000。到了上限会暂停并在这里提示，由你决定是否继续，不会自动续上。');
    expect(Array.from(root.querySelectorAll<HTMLInputElement>('[data-learning-limit]'), (input) => input.value)).toEqual(['3', '60000', '20000']);
    expect((root.querySelector('[data-learning-budget-adjust]') as HTMLDetailsElement).open).toBe(false);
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
    expect(root.textContent).toContain('这次开启后已整理 2 / 3 次，已预留用量 40,000 / 60,000。');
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
      passStatus: [pass(77, 'unknown', { events: 4 }), pass(78, 'completed', { events: 6, usedTokens: 1200 }), pass(79, 'not-sent', { events: 2, automaticRetry: true }),
        pass(80, 'refused', { usedTokens: 0 }), pass(81, 'running')] }) });
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-blocked')).toBe('budget');
    // Unknown stays unknown: nothing says the content was not sent or that the pass was cancelled, and nothing offers a resend.
    expect(text()).toContain('发送结果不确定：1 条。内容可能已经发出；AI7 不会自动重发。');
    // Each pass in facts: its outcome, how much it held, and what was set aside against what was reported. Unreported is not zero.
    const passLine = (outcome: string) => root.querySelector(`[data-learning-pass="${outcome}"]`)!.textContent!;
    expect(passLine('unknown')).toContain('发送结果不确定，内容可能已经发出；AI7 不会自动重发 · 4 条内容 · 预留用量 20,000（仍计入上限），实际用量未报告');
    expect(passLine('unknown')).not.toMatch(/实际用量 0|已取消|没有发出/u);
    expect(passLine('completed')).toContain('已完成 · 6 条内容 · 预留用量 20,000，实际用量 1,200');
    expect(passLine('not-sent')).toContain('没有发出，之后的整理会再处理这些内容 · 2 条内容 · 预留用量 20,000，实际用量未报告');
    expect(passLine('refused')).toContain('收到了回答，但没有采用其中任何结果 · 1 条内容 · 预留用量 20,000，实际用量 0');
    expect(passLine('running')).toContain('正在整理');
    expect(root.querySelector('[data-learning-queue]')!.textContent).not.toMatch(/重试|重发一次|重新发送|未发送|没有发送/u);
    // Continuing is a new explicit grant: the spent grant's own limits are shown first, editable, and nothing renews by itself.
    expect(text()).toContain('不会自动续上');
    expect(root.querySelector('[data-learning-budget]')!.textContent).toContain('最多整理 7 次，总用量不超过 70,000，每次整理不超过 10,000');
    expect(root.querySelector('[data-learning-budget-adjust]')!.textContent).toContain(LEARNING_BUDGET_LABELS.fromGrant);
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
    // The learning record moved under the page (another entry was written): read again, say so, grant nothing.
    api.authorizeBackgroundLearning.mockRejectedValueOnce(refusal('EDITORIAL_LEARNING_INVALID', '学习记录已变化或不可用，请重新查看。'));
    press(root, 'authorize').click(); await settle();
    expect(status()).toBe(LEARNING_QUEUE_STATUS.changed);
    expect(api.inspectLearningQueue).toHaveBeenCalledTimes(3);
    expect(root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-state')).toBe('awaiting-authorization');
  });

  const limit = (root: Element, key: string) => root.querySelector<HTMLInputElement>(`[data-learning-limit="${key}"]`)!;
  const type = (root: Element, key: string, value: string) => { limit(root, key).value = value; (limit(root, key) as unknown as MiniElement).dispatchEvent({ type: 'input' }); };

  it('grants the limits the editor changed, shows them before the action, and keeps them when the service refuses', async () => {
    const { api, root, status } = await mount();
    type(root, 'maxPasses', '5'); type(root, 'totalTokens', '90000');
    expect(root.querySelector('[data-learning-budget]')!.textContent).toContain('最多整理 5 次，总用量不超过 90,000，每次整理不超过 20,000');
    // A limit that is no positive whole number is never sent: the action waits for it.
    type(root, 'perPassTokens', '');
    expect(root.querySelector('[data-learning-budget]')!.textContent).toBe(LEARNING_BUDGET_LABELS.incomplete);
    expect(press(root, 'authorize').disabled).toBe(true);
    press(root, 'authorize').click(); await settle();
    expect(api.authorizeBackgroundLearning).not.toHaveBeenCalled();
    type(root, 'perPassTokens', '95000');
    // The service judges the limits themselves; its refusal keeps what the editor wrote and opens the fields.
    api.authorizeBackgroundLearning.mockRejectedValueOnce(refusal('LEARNING_INPUT_INVALID', '学习预算无效。'));
    press(root, 'authorize').click(); await settle();
    expect(api.authorizeBackgroundLearning).toHaveBeenLastCalledWith({ expectedEntries: 4, offerDigest: 'd'.repeat(64), budget: { maxPasses: 5, totalTokens: 90_000, perPassTokens: 95_000 } });
    expect(status()).toBe(LEARNING_BUDGET_LABELS.refused);
    expect(['maxPasses', 'totalTokens', 'perPassTokens'].map((key) => limit(root, key).value)).toEqual(['5', '90000', '95000']);
    expect((root.querySelector('[data-learning-budget-adjust]') as HTMLDetailsElement).open).toBe(true);
    expect(document.activeElement).toBe(limit(root, 'maxPasses'));
    type(root, 'perPassTokens', '30000');
    press(root, 'authorize').click(); await settle();
    expect(api.authorizeBackgroundLearning).toHaveBeenLastCalledWith({ expectedEntries: 4, offerDigest: 'd'.repeat(64), budget: { maxPasses: 5, totalTokens: 90_000, perPassTokens: 30_000 } });
    expect(root.textContent).toContain('这次开启后已整理 0 / 5 次，已预留用量 0 / 90,000。');
  });

  it('opens with an earlier, smaller candidate-only choice and says what that consent still does and that the grant replaces it', async () => {
    const prior = { maxPasses: 1, totalTokens: 20_000, perPassTokens: 20_000 };
    const { api, root, text } = await mount({ prior });
    expect(text()).toContain('你以前同意过「空闲时整理」：在那个范围内，学习内容仍可能发送给模型整理，但只给出待你确认的审阅偏好。');
    expect(text()).not.toContain('现在不会发送学习内容');
    expect(text()).toContain(LEARNING_REPLACES_PRIOR_NOTE);
    expect(root.querySelector('[data-learning-budget]')!.textContent).toContain('最多整理 1 次，总用量不超过 20,000，每次整理不超过 20,000');
    expect(root.querySelector('[data-learning-budget-adjust]')!.textContent).toContain(LEARNING_BUDGET_LABELS.fromPrior);
    press(root, 'authorize').click(); await settle();
    expect(api.authorizeBackgroundLearning).toHaveBeenCalledWith({ expectedEntries: 4, offerDigest: 'd'.repeat(64), budget: prior });
  });

  it('never carries a larger earlier choice into automatic learning, and lowers member by member', () => {
    expect(startingLearningBudget(null, null)).toEqual({ budget: DEFAULT_LEARNING_BUDGET, from: 'default' });
    expect(startingLearningBudget(null, { maxPasses: 50, totalTokens: 5_000_000, perPassTokens: 80_000 })).toEqual({ budget: DEFAULT_LEARNING_BUDGET, from: 'default' });
    expect(startingLearningBudget(null, { maxPasses: 10, totalTokens: 30_000, perPassTokens: 30_000 })).toEqual({ budget: { maxPasses: 3, totalTokens: 30_000, perPassTokens: 20_000 }, from: 'prior' });
    const granted = { maxPasses: 40, totalTokens: 900_000, perPassTokens: 30_000 };
    expect(startingLearningBudget(granted, { maxPasses: 1, totalTokens: 1, perPassTokens: 1 })).toEqual({ budget: granted, from: 'grant' });
    expect(readLearningBudget({ maxPasses: ' 3 ', totalTokens: '60000', perPassTokens: '20000' })).toEqual(DEFAULT_LEARNING_BUDGET);
    for (const bad of ['', '0', '-1', '1.5', '1e3', 'abc', '99999999999999999999']) expect(readLearningBudget({ maxPasses: bad, totalTokens: '1', perPassTokens: '1' })).toBeNull();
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
    const { root, text } = await mount({ rules: [shown], sources: [counted(1), counted(2, { weight: 'opposing', decision: 'rejected' })] });
    const row = root.querySelector(`[data-background-memory="${shown.itemId}"]`)!;
    expect(row.getAttribute('data-memory-state')).toBe('active');
    for (const words of ['合成规则 1', '适用条件：仅限正文', '例外：引文除外', '错别字与规范用语', '《合成之书》', 'AI 归纳 · 自动启用', '依据：5 次相互独立的编辑决定。',
      '现在核对：记录了 2 条来源，仍然算数的有 2 条；同一个决定带来的几条只算一项，合计 1 项支持、1 项反对，来自 1 本书。', '已启用']) expect(row.textContent).toContain(words);
    expect(text()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{64}/iu);
    setTechnicalLayerVisible(true);
    const developer = host(); await mountLearningManagement({ root: developer, api: setup({ rules: [shown] }).api }).load();
    expect(developer.textContent).toContain(shown.itemId);
  });

  it('says whether the latest review carried a rule, and nothing before the first one', async () => {
    const made = setup({ rules: [rule(1, 'active'), rule(2, 'active')] });
    const read = made.api.inspectBackgroundLearningMemory.getMockImplementation()!;
    made.api.inspectBackgroundLearningMemory.mockImplementation(async (input) => {
      const page = await read(input);
      return { ...page, provenance: page.provenance.map((entry, index) => ({ ...entry, lastReview: index === 0 ? { title: '合成之书', startedAt: AT, carried: true } : null })) };
    });
    const root = host();
    await mountLearningManagement({ root, api: made.api }).load();
    const lines = [...root.querySelectorAll('[data-background-memory]')].map((row) => row.querySelector('.learning-rule-use')?.textContent ?? null);
    expect(lines).toEqual([expect.stringMatching(/^最近一次审阅（《合成之书》，.+）带入了这条审阅偏好。$/u), null]);
    expect(memoryLastReviewLine({ title: '合成之书', startedAt: AT, carried: false }, () => '今天')).toBe('最近一次审阅（《合成之书》，今天）没有带入这条审阅偏好。');
  });

  it('lists what a version rests on: each source, the ones sharing a decision, the ones that no longer count and why, and an action only where an entrance was given', async () => {
    const sources: LearningMemorySource[] = [
      counted(1, { origin: 'feedback', explicit: 'button', entrance: { kind: 'material', materialKey: MATERIAL_KEY } }),
      counted(1, { origin: 'manual', decision: null, eligibility: 'book', entrance: { kind: 'signal', signalId: SIGNAL_ID } }),
      counted(2, { weight: 'opposing', decision: 'rejected', book: null, entrance: null }),
      { origin: 'word', weight: 'supporting', standing: 'unavailable', reason: 'withdrawn', recordedAt: AT, book: { bookId: uuid(7), title: '合成之书' } },
      { origin: 'supervision', weight: 'supporting', standing: 'unavailable', reason: 'book-only' },
    ];
    const { api, root, openMaterial, changed, status } = await mount({ rules: [rule(1)], sources });
    const block = () => root.querySelector(`[data-evidence-version="${uuid(1001)}"]`)!;
    const listed = () => Array.from(block().querySelectorAll('.learning-source'), (node) => node.querySelector('p')!.textContent);
    expect(root.textContent).toContain('记录了 5 条来源，仍然算数的有 3 条；同一个决定带来的几条只算一项，合计 1 项支持、1 项反对');
    expect(block().textContent).toContain('编号相同的几条来自同一个决定，只算一项。');
    // The first page, then the rest by the service's own offsets: two at a time here, never guessed from how many came.
    expect(listed()).toHaveLength(2);
    press(block(), 'sources-more').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1), beforeOrdinal: 2, sourceOffset: 2 });
    press(block(), 'sources-more').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1), beforeOrdinal: 2, sourceOffset: 4 });
    expect(block().querySelector('[data-learning-manage="sources-more"]')).toBeNull();
    expect(listed()).toEqual([
      `支持 · 审阅卡片上的反馈 · 《合成之书》 · 接受 · 你选了「记为长期偏好」 · 第 1 项 · 可用于本社 · ${localInstantLabel(AT)}`,
      `支持 · 直接修改稿件 · 《合成之书》 · 第 1 项 · 只用于这本书 · ${localInstantLabel(AT)}`,
      `反对 · 对修改建议的处理 · 拒绝 · 第 2 项 · 可用于本社 · ${localInstantLabel(AT)}`,
      `支持 · Word 文件修订 · 《合成之书》 · ${localInstantLabel(AT)} · 现在不算数：来源已撤回`,
      '支持 · 学习指令 · 现在不算数：只能用于它所在的那本书，不能支持本社范围的审阅偏好',
    ]);
    // One action per entrance the service gave, none elsewhere; no key of a material or signal is drawn anywhere.
    const actions = Array.from(block().querySelectorAll('.learning-source'), (node) => Array.from(node.querySelectorAll('button'), (item) => item.textContent));
    expect(actions).toEqual([['在「学习回溯」中查看'], ['不再用这条内容学习'], [], [], []]);
    const drawn = [root.textContent, ...Array.from(root.querySelectorAll('*'), (node) => Array.from((node as unknown as MiniElement).attributes.values()).join(' '))].join(' ');
    expect(drawn).not.toContain(MATERIAL_KEY);
    expect(drawn).not.toContain(SIGNAL_ID);
    press(block(), 'source-open').click();
    expect(openMaterial).toHaveBeenCalledExactlyOnceWith(BOOK, MATERIAL_KEY);
    // Stopping one source is asked first, says what it does, and goes through the existing stop of that one material.
    press(block(), 'source-stop').click();
    expect(block().querySelector('.learning-rule-confirm')!.textContent).toContain('停止后，AI7 不再用这条内容学习，依靠它的审阅偏好会按剩下的来源重新核对。这条内容本身和已有的记录不会被删除。');
    press(block(), 'cancel').click();
    expect(api.changeEditorialLearning).not.toHaveBeenCalled();
    press(block(), 'source-stop').click(); press(block(), 'confirm').click(); await settle();
    expect(api.changeEditorialLearning).toHaveBeenCalledExactlyOnceWith({ kind: 'material', signalId: SIGNAL_ID });
    expect(status()).toBe('已停止使用这条内容。下面是重新核对后的审阅偏好。');
    expect(changed).toHaveBeenCalledOnce();
    // Read again from the start: the stopped source now says why it no longer counts, and nothing from the old pages is kept.
    expect(listed()).toEqual([`支持 · 审阅卡片上的反馈 · 《合成之书》 · 接受 · 你选了「记为长期偏好」 · 第 1 项 · 可用于本社 · ${localInstantLabel(AT)}`,
      '支持 · 直接修改稿件 · 现在不算数：这本书或这条内容已被排除在学习之外']);
    expect(root.textContent).toContain('记录了 5 条来源，仍然算数的有 2 条');
  });

  it('never appends sources of another version or of counts that moved: it reads the rules again and says so', async () => {
    const sources = [counted(1), counted(2), counted(3), counted(4)];
    const { api, root, state, status } = await mount({ rules: [rule(1)], sources });
    const block = () => root.querySelector('.learning-sources')!;
    // The version moved before the next page was asked: the cursor answers nothing for it.
    state.rules = [rule(1, 'active', { versionId: uuid(5000), ordinal: 2 })];
    press(block(), 'sources-more').click(); await settle();
    expect(status()).toBe('这条审阅偏好的来源刚刚有变化，已重新读取。');
    expect(block().getAttribute('data-evidence-version')).toBe(uuid(5000));
    expect(block().querySelectorAll('.learning-source')).toHaveLength(2);
    // Same version, but a source stopped counting between the pages: the first page shown is stale, so it is read again too.
    state.sources = [counted(1), { origin: 'decision', weight: 'supporting', standing: 'unavailable', reason: 'excluded' }, counted(3), counted(4)];
    const reads = api.inspectBackgroundLearningMemory.mock.calls.length;
    press(block(), 'sources-more').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1), beforeOrdinal: 3, sourceOffset: 2 });
    expect(api.inspectBackgroundLearningMemory.mock.calls.length).toBe(reads + 1);
    expect(status()).toBe('这条审阅偏好的来源刚刚有变化，已重新读取。');
    expect(root.textContent).toContain('仍然算数的有 3 条');
    expect(block().querySelectorAll('.learning-source')).toHaveLength(2);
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
    api.changeBackgroundLearningMemory.mockRejectedValueOnce(refusal('LEARNING_MEMORY_EVIDENCE_UNAVAILABLE', LEARNING_MEMORY_REFUSALS.LEARNING_MEMORY_EVIDENCE_UNAVAILABLE));
    press(row(), 'restore').click(); await settle();
    expect(status()).toBe('没有改动：它依据的来源已撤回、停用或有了变化，现在不能核对。');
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

  it('says each refusal the service names in its own sentence, reads again, and keeps what the editor wrote', async () => {
    const { api, root, state, status } = await mount({ rules: [rule(1)] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    const named = (code: keyof typeof LEARNING_MEMORY_REFUSALS) => refusal(code, LEARNING_MEMORY_REFUSALS[code]);
    api.changeBackgroundLearningMemory.mockImplementationOnce(async () => { state.rules = [rule(1, 'conflict', { versionId: uuid(5000), ordinal: 2, basis: { kind: 'conflict', reason: '存在有效反例。' } })]; throw named('LEARNING_MEMORY_MOVED'); });
    press(row(), 'deactivate').click(); await settle();
    expect(status()).toBe('没有改动：这条审阅偏好刚刚有变化，请看过现在的内容再操作。');
    expect(row().getAttribute('data-memory-state')).toBe('conflict');
    expect(row().textContent).toContain('说明：存在有效反例。');
    press(row(), 'edit').click();
    const field = () => row().querySelector<HTMLTextAreaElement>('[data-memory-field="rule"]')!;
    const submit = async () => { (row().querySelector('[data-memory-edit]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await settle(); };
    field().value = '合成规则 新写法'; (field() as unknown as MiniElement).dispatchEvent({ type: 'input' });
    // Every named refusal, and any other failure in its own words, leaves the draft in the form over the version just read again.
    for (const code of Object.keys(LEARNING_MEMORY_REFUSALS) as Array<keyof typeof LEARNING_MEMORY_REFUSALS>) {
      api.changeBackgroundLearningMemory.mockRejectedValueOnce(named(code));
      await submit();
      expect(row().querySelector('[role="alert"]')!.textContent).toBe(LEARNING_MEMORY_REFUSALS[code]);
      expect(field().value).toBe('合成规则 新写法');
      expect(document.activeElement).toBe(field());
    }
    api.changeBackgroundLearningMemory.mockRejectedValueOnce(refusal('DATABASE_REPLACEMENT_WAITING', '正在更换资料库，请稍后再试。'));
    await submit();
    expect(row().querySelector('[role="alert"]')!.textContent).toBe('正在更换资料库，请稍后再试。');
    expect(field().value).toBe('合成规则 新写法');
    // The version moved under an open edit: the row shows the new one, the draft stays, and the next save names the new version.
    api.changeBackgroundLearningMemory.mockImplementationOnce(async () => { state.rules = [rule(1, 'active', { versionId: uuid(6000), ordinal: 3, rule: '别处改过的规则' })]; throw named('LEARNING_MEMORY_MOVED'); });
    await submit();
    expect(row().querySelector('.learning-rule-text')!.textContent).toBe('别处改过的规则');
    expect(field().value).toBe('合成规则 新写法');
    await submit();
    expect(api.changeBackgroundLearningMemory).toHaveBeenLastCalledWith({ itemId: uuid(1), expectedVersionId: uuid(6000), action: 'edit', rule: '合成规则 新写法', conditions: [], exceptions: [] });
    expect(status()).toBe(MEMORY_ACTION_DONE.edit);
    expect(root.textContent).not.toContain('记忆');
  });

  it('pages a rule\'s history back and forward by ordinal', async () => {
    const { api, root, surface } = await mount({ rules: [rule(1)] });
    const row = () => root.querySelector(`[data-background-memory="${uuid(1)}"]`)!;
    const versions = () => Array.from(row().querySelectorAll('[data-memory-version]'), (node) => node.getAttribute('data-memory-version'));
    press(row(), 'history').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1) });
    expect(versions()).toEqual(['4', '3']);
    expect(row().querySelector('[data-memory-history]')!.textContent).toContain('当时的内容：合成规则 1 第 4 版');
    expect(row().querySelector('[data-memory-history]')!.textContent).toContain('已停用');
    // Each version of the history says what it rests on as it stands today, with its own sources.
    const fourth = row().querySelector('[data-memory-version="4"]')!;
    expect(fourth.textContent).toContain('记录了 2 条来源，仍然算数的有 2 条；同一个决定带来的几条只算一项，合计 1 项支持、0 项反对');
    expect(fourth.querySelector(`[data-evidence-version="${uuid(2004)}"]`)!.querySelectorAll('.learning-source')).toHaveLength(2);
    expect(row().querySelector('[data-memory-version="3"]')!.textContent).toContain('现在核对：这一版没有记录来源。');
    press(row(), 'history-earlier').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1), beforeOrdinal: 3 });
    expect(versions()).toEqual(['2', '1']);
    expect(row().querySelector('[data-learning-manage="history-earlier"]')).toBeNull();
    press(row(), 'history-newer').click(); await settle();
    expect(api.inspectBackgroundLearningMemoryHistory).toHaveBeenLastCalledWith({ itemId: uuid(1) });
    expect(versions()).toEqual(['4', '3']);
    press(row(), 'history-close').click();
    expect(row().querySelector('[data-memory-history]')).toBeNull();
    // A history left open closes when the rules are read again: what its versions rested on is of the earlier reading.
    press(row(), 'history').click(); await settle();
    expect(versions()).toEqual(['4', '3']);
    await surface.refresh();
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

describe('the two learning sections of the page', () => {
  function linked(start: { prior?: LearningCurationBudget | null } = {}) {
    const record = { enabled: true, entries: 4, grant: null as LearningCurationBudget | null, prior: start.prior ?? null as LearningCurationBudget | null };
    const page = (): EditorialLearningProjection => ({ basis: '合成依据', enabled: record.enabled, controlEntries: record.entries, excludedBooks: [], excludedMaterials: [], signals: [], items: [],
      nextSignalOffset: null, nextItemOffset: null, nextExclusionOffset: null,
      curation: { available: true, offerDigest: 'c'.repeat(64), disclosure: '候选整理说明', envelope: record.prior === null ? null : { budget: record.prior } as never, passesUsed: 0, reservedTokens: 0, recentRuns: [] } });
    const api = {
      inspectEditorialLearning: vi.fn(async () => page()),
      inspectGlobalAgent: vi.fn(async () => ({ categories: [], books: [], directives: [], items: [] })),
      inspectHouseReviewPreference: vi.fn(async () => ({ current: null, history: [], basis: '合成依据' })),
      inspectBackgroundLearningMemory: vi.fn(async () => ({ items: [], nextCursor: null })),
      inspectLearningQueue: vi.fn(async () => queue({ state: !record.enabled ? 'disabled' : record.grant === null ? 'awaiting-authorization' : 'waiting', controlEntries: record.entries,
        grant: record.grant === null ? null : { budget: record.grant, passesUsed: 0, reservedTokens: 0 } })),
      authorizeBackgroundLearning: vi.fn(async (input: Parameters<RendererApi['authorizeBackgroundLearning']>[0]) => {
        if (input.expectedEntries !== record.entries) throw refusal('EDITORIAL_LEARNING_INVALID', '学习记录已变化或不可用，请重新查看。');
        Object.assign(record, { enabled: true, grant: input.budget, prior: null, entries: record.entries + 1 });
        return queue({ state: 'waiting', controlEntries: record.entries, grant: { budget: input.budget, passesUsed: 0, reservedTokens: 0 } });
      }),
      changeEditorialLearning: vi.fn(async (input: Parameters<RendererApi['changeEditorialLearning']>[0]) => {
        if (input.kind !== 'switch') throw new Error('synthetic');
        if (input.expectedEntries !== record.entries) throw refusal('EDITORIAL_LEARNING_INVALID', '学习记录已变化或不可用，请重新查看。');
        Object.assign(record, { enabled: input.enabled, grant: null, prior: input.curation ?? null, entries: record.entries + 1 });
        return page();
      }),
    };
    return { api, record, renderer: api as unknown as RendererApi };
  }
  const state = (root: Element) => root.querySelector('[data-learning-queue]')!.getAttribute('data-queue-state');
  const toggle = (root: Element, on: boolean) => { const input = root.querySelector<HTMLInputElement>('[data-learning-enabled]')!; input.checked = on; (input as unknown as MiniElement).dispatchEvent({ type: 'change' }); };

  it('keep 本机学习 and 自动学习 on one record: each follows the other and neither writes at a stale entry count', async () => {
    const { api, record, renderer } = linked(); const root = host();
    await mountReviewPreferences(root, renderer, vi.fn());
    expect(root.querySelector('[data-learning-management]')).not.toBeNull();
    expect(state(root)).toBe('awaiting-authorization');
    toggle(root, false); await settle();
    expect(state(root)).toBe('disabled');
    toggle(root, true); await settle();
    expect(state(root)).toBe('awaiting-authorization');
    // The grant moves the record; the list reads it again, so the real off switch still works at once.
    press(root, 'authorize').click(); await settle();
    expect(api.authorizeBackgroundLearning).toHaveBeenLastCalledWith({ expectedEntries: 6, offerDigest: 'd'.repeat(64), budget: DEFAULT_LEARNING_BUDGET });
    expect(state(root)).toBe('waiting');
    expect(root.querySelector<HTMLInputElement>('[data-learning-enabled]')!.checked).toBe(true);
    toggle(root, false); await settle();
    expect(api.changeEditorialLearning).toHaveBeenLastCalledWith({ kind: 'switch', enabled: false, expectedEntries: 7 });
    expect(record).toMatchObject({ enabled: false, grant: null });
    expect(state(root)).toBe('disabled');
    expect(root.querySelector('[role="status"]')!.textContent).not.toBe(LEARNING_QUEUE_STATUS.changed);
  });

  it('keep the earlier candidate-only panel from speaking for, or silently ending, automatic learning', async () => {
    setTechnicalLayerVisible(true);
    const prior = { maxPasses: 2, totalTokens: 40_000, perPassTokens: 20_000 };
    const { api, record, renderer } = linked({ prior }); const root = host();
    await mountReviewPreferences(root, renderer, vi.fn());
    const panel = () => root.querySelector('[data-candidate-curation]')!;
    // Before: the earlier consent stands, is named as the earlier way, and its limits are where the grant starts.
    expect(panel().getAttribute('data-candidate-curation')).toBe('current');
    expect(panel().textContent).toContain('只生成待你接受的候选，不会自动启用');
    expect(panel().querySelector('form')).not.toBeNull();
    expect(Array.from(root.querySelectorAll<HTMLInputElement>('[data-learning-limit]'), (input) => input.value)).toEqual(['2', '40000', '20000']);
    expect(root.querySelector('[data-learning-terms]')!.textContent).toContain(LEARNING_REPLACES_PRIOR_NOTE);
    press(root, 'authorize').click(); await settle();
    expect(record).toMatchObject({ grant: prior, prior: null });
    // Granted: the panel no longer claims the records stay local, and offers no form that would end the grant.
    expect(panel().getAttribute('data-candidate-curation')).toBe('superseded');
    expect(panel().textContent).toContain('自动学习已开启');
    expect(panel().textContent).not.toContain('只保留在本机');
    expect(panel().querySelector('form')).toBeNull();
    expect(panel().textContent).toContain('请先在上方暂停自动学习');
    // Paused: nothing is sent under either consent, and the earlier form is offered again.
    press(root, 'pause').click(); await settle();
    expect(api.changeEditorialLearning).toHaveBeenLastCalledWith({ kind: 'switch', enabled: true, expectedEntries: 5 });
    expect(panel().getAttribute('data-candidate-curation')).toBe('current');
    expect(panel().textContent).toContain('尚未设置模型整理范围；现有学习记录只保留在本机。');
    expect(panel().querySelector('form')).not.toBeNull();
    expect(root.querySelector('[data-learning-queue]')!.textContent).toContain('现在不会发送学习内容');
  });
});
