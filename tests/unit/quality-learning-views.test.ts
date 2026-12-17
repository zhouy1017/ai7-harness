import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localInstantLabel } from '../../src/renderer/plan-preview-labels.js';
import { mountEditorialMemory } from '../../src/renderer/knowledge-base-memory.js';
import { mountFeedbackHistory } from '../../src/renderer/feedback-history.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { EditorialLearningProjection, FeedbackHistoryProjection, GlobalAgentProjection, RendererApi } from '../../src/shared/protocol.js';
import type { EditorialMemoryVersion } from '../../src/shared/protocol/learning.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(false); });
afterEach(() => { vi.unstubAllGlobals(); setTechnicalLayerVisible(true); restore(); });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
function host(): HTMLElement { const root = document.createElement('main'); miniDocument.body.append(root as unknown as MiniElement); return root; }
function click(root: Element, label: string): void { Array.from(root.querySelectorAll('button')).find((button) => button.textContent === label)!.click(); }
const ID = '10000000-0000-4000-8000-000000000001';
const AT = '2026-11-06T12:00:00.000Z';
const memory = (itemId: string, state: EditorialMemoryVersion['state']): EditorialMemoryVersion => ({
  schema: 'ai7.global-editorial-memory/2', itemId, versionId: `${itemId}-version`, ordinal: 1, supersedes: null,
  recordedAt: AT, operationalScope: 'development-ci', applicability: { kind: 'house' }, editorialDimension: 'typos-and-usage',
  title: state === 'proposed' ? '保留作者的短句' : '统一术语', confidence: .8, state, actor: 'AI7', actionId: ID,
  action: 'create', signalIds: [], positiveExamples: [], negativeExamples: [], sources: [], parentVersions: [], supervisionDirectiveRefs: [],
});
function learning(directives: GlobalAgentProjection['directives'] = []) {
  let page: EditorialLearningProjection = {
    basis: '工程依据 SHA ' + 'a'.repeat(64), enabled: true, controlEntries: 2, excludedBooks: [], excludedMaterials: [], signals: [],
    items: [memory('active', 'active'), memory('candidate', 'proposed')].map((current) => ({ current, usable: current.state === 'active', history: [current],
      row: { group: current.state === 'active' ? 'enabled' as const : 'pending' as const, changedAt: AT, origin: 'ai' as const, reenable: null, pin: current.versionId, pausedInUse: false } })),
    nextSignalOffset: null, nextItemOffset: null, nextExclusionOffset: null,
    curation: { available: true, offerDigest: 'a'.repeat(64), disclosure: '整理预算', envelope: null, passesUsed: 0, reservedTokens: 0, recentRuns: [] },
  };
  const change = (itemId: string, state: EditorialMemoryVersion['state']) => {
    page = { ...page, items: page.items.map((item) => item.current.itemId === itemId
      ? { ...item, current: { ...item.current, state } as EditorialMemoryVersion, usable: state === 'active', row: { ...item.row, group: state === 'active' ? 'enabled' : state === 'proposed' ? 'pending' : 'disabled', reenable: state === 'inactive' ? { standing: 'allowed', sentence: '可以重新启用，恢复到停用前的样子。' } : null } } : item) }; return page;
  };
  let global = { categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语' }], books: [], directives, items: [
    { kind: 'preference', itemId: 'legacy', revisionId: 'legacy-version', categoryId: 'typos-and-usage', bookId: null, text: '沿用本社用语', state: 'active', lineage: [], row: { group: 'enabled', origin: 'editor', changedAt: AT, pausedInUse: false, pin: 'legacy-version', reenable: null as import('../../src/shared/protocol/learning.js').ReviewPreferenceRow['reenable'] } },
  ] };
  const api = {
    inspectEditorialLearning: vi.fn(async () => page), inspectGlobalAgent: vi.fn(async () => global),
    inspectHouseReviewPreference: vi.fn(async () => ({ current: null, history: [] })),
    acceptEditorialMemory: vi.fn(async (input: Parameters<RendererApi['acceptEditorialMemory']>[0]) => change(input.itemId, 'active')),
    deactivateEditorialMemory: vi.fn(async (input: Parameters<RendererApi['deactivateEditorialMemory']>[0]) => change(input.itemId, 'inactive')),
    reenableReviewPreference: vi.fn(async (input: Parameters<RendererApi['reenableReviewPreference']>[0]) => change(input.itemId, 'active')),
    deleteReviewPreference: vi.fn(async (input: Parameters<RendererApi['deleteReviewPreference']>[0]) => { page = { ...page, items: page.items.filter((item) => item.current.itemId !== input.itemId) }; return page; }),
    changeEditorialLearning: vi.fn(async (input: Parameters<RendererApi['changeEditorialLearning']>[0]) => { page = { ...page, enabled: input.kind === 'switch' ? input.enabled : page.enabled, controlEntries: 3 }; return page; }),
    recordLearningSupervision: vi.fn(async () => (global = { ...global, items: global.items.map((item) => ({ ...item, state: 'inactive', row: { ...item.row, group: 'disabled', reenable: { standing: 'allowed' as const, sentence: '可以重新启用，恢复到停用前的样子。' } } })) })),
  } satisfies Partial<Record<keyof RendererApi, unknown>>;
  return { api, renderer: api as unknown as RendererApi, setPage: (next: EditorialLearningProjection) => { page = next; }, getPage: () => page };
}

it('moves the same entry through stop, re-enable and stop with one request and restored focus', async () => {
  const root = host(); const { api, renderer } = learning(); await mountEditorialMemory(root, renderer, vi.fn());
  const row = () => root.querySelector('[data-memory-item="active"]')!;
  click(row(), '停用'); await settle();
  expect(root.querySelector('[role="status"]')!.textContent).toBe('已停用这条审阅偏好。');
  expect(root.querySelector('[data-disabled-preferences]')!.textContent).toContain('统一术语');
  const reenable = Array.from(row().querySelectorAll('button')).find((button) => button.textContent === '重新启用')!;
  reenable.click(); reenable.click(); await settle();
  expect(api.reenableReviewPreference).toHaveBeenCalledOnce();
  expect(api.reenableReviewPreference).toHaveBeenCalledWith({ itemId: 'active', expectedRevisionId: 'active-version', actionId: expect.any(String) });
  expect(document.activeElement?.textContent).toBe('停用');
  expect(root.querySelector('[role="status"]')!.textContent).toBe('已重新启用这条审阅偏好。');
  expect((document.activeElement as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'Enter', repeat: true })).toBe(false);
  click(row(), '停用'); await settle();
  expect(document.activeElement?.textContent).toBe('重新启用');
});

it('confirms deletion inside the row, cancels without sending and submits a repeated press once', async () => {
  const nativeConfirm = vi.fn(); vi.stubGlobal('confirm', nativeConfirm);
  const root = host(); const { api, renderer } = learning(); await mountEditorialMemory(root, renderer, vi.fn());
  const row = () => root.querySelector('[data-memory-item="active"]')!;
  click(row(), '停用'); await settle(); click(row(), '删除…');
  expect(row().textContent).toContain('删除审阅偏好「统一术语」？删除后它不再使用，也不再列在这里；学习回溯里的记录保留。删除后不能恢复。');
  expect(document.activeElement?.textContent).toBe('取消');
  click(row(), '取消'); expect(api.deleteReviewPreference).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe('删除…');
  click(row(), '删除…');
  (root.querySelector('.review-preference-confirm') as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  expect(root.querySelector('.review-preference-confirm')).toBeNull();
  expect(document.activeElement?.textContent).toBe('删除…');
  click(row(), '删除…');
  const confirm = Array.from(row().querySelectorAll('button')).find((button) => button.textContent === '确认删除')!;
  confirm.click(); confirm.click(); await settle();
  expect(api.deleteReviewPreference).toHaveBeenCalledOnce(); expect(row()).toBeNull();
  expect(api.deleteReviewPreference).toHaveBeenCalledWith({ itemId: 'active', expectedRevisionId: 'active-version', actionId: expect.any(String) });
  expect(root.querySelector('[role="status"]')!.textContent).toBe('已删除这条审阅偏好。');
  expect(nativeConfirm).not.toHaveBeenCalled();
});

it.each([
  ['REVIEW_PREFERENCE_CHANGED', '这条审阅偏好刚在别处改过，已重新读取。'],
  ['REVIEW_PREFERENCE_ALREADY_REENABLED', '这条审阅偏好已经重新启用了。'],
  ['REVIEW_PREFERENCE_DELETED', '这条审阅偏好已经删除了。'],
  ['REVIEW_PREFERENCE_MERGED', '这条审阅偏好已并入另一条，不能单独重新启用。'],
  ['REVIEW_PREFERENCE_MATERIAL_STOPPED', '这条审阅偏好依据的学习材料已停止今后使用，不能重新启用。'],
])('keeps refusal %s inside deletion confirmation and reads both owners again', async (code, message) => {
  const root = host(); const { api, renderer } = learning(); await mountEditorialMemory(root, renderer, vi.fn());
  click(root.querySelector('[data-memory-item="active"]')!, '停用'); await settle();
  const before = api.inspectGlobalAgent.mock.calls.length;
  api.deleteReviewPreference.mockRejectedValueOnce({ code, message });
  click(root.querySelector('[data-memory-item="active"]')!, '删除…'); click(root, '确认删除'); await settle();
  expect(root.querySelector('.review-preference-confirm')!.textContent).toContain(message);
  expect(document.activeElement?.textContent).toBe('取消');
  expect(api.inspectGlobalAgent.mock.calls.length).toBe(before + 1);
  expect(api.inspectEditorialLearning).toHaveBeenCalledTimes(2);
});

it('uses the row projection for groups, provenance, pauses, local time and denied re-enable', async () => {
  const root = host(); const setup = learning(); const page = setup.getPage();
  setup.setPage({ ...page, items: page.items.map((item, index) => ({ ...item, history: [], row: { ...item.row,
    group: index === 0 ? 'disabled' : 'enabled', origin: index === 0 ? 'editor' : 'ai', pausedInUse: index === 1,
    reenable: index === 0 ? { standing: 'merged', sentence: '已并入另一条，不能单独重新启用。' } : null } })) });
  await mountEditorialMemory(root, setup.renderer, vi.fn());
  expect(root.querySelector('[data-disabled-preferences]')!.textContent).toContain(`${localInstantLabel(AT)}停用`);
  expect(root.querySelector('[data-disabled-preferences]')!.textContent).not.toContain('AI 归纳');
  expect(root.querySelector('[data-disabled-preferences]')!.textContent).toContain('已并入另一条');
  expect(Array.from(root.querySelector('[data-disabled-preferences]')!.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['删除…']);
  expect(root.querySelector('[data-memory-preferences]')!.textContent).toContain('AI 归纳 · 来源受限，暂停使用');
  expect(root.textContent).not.toMatch(/记忆|2026-11-06T|active-version|candidate-version/u);
});

it('leaves a detached page and its status untouched when an action finishes', async () => {
  const root = host(); const { api, renderer, getPage } = learning();
  let finish!: (page: EditorialLearningProjection) => void;
  api.deactivateEditorialMemory.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await mountEditorialMemory(root, renderer, vi.fn()); click(root.querySelector('[data-memory-item="active"]')!, '停用');
  const section = root.querySelector('section')!; const text = section.textContent; root.replaceChildren();
  finish(getPage()); await settle(); expect(section.textContent).toBe(text);
});

it.each([1, 2, 3])('focuses the next first action or remaining group heading after delete (%s stopped rows)', async (count) => {
  const setup = learning(); const root = host(); const page = setup.getPage(); const base = page.items[0]!;
  setup.setPage({ ...page, items: Array.from({ length: count }, (_, index) => ({ ...base,
    current: { ...base.current, itemId: `row-${index}` }, row: { ...base.row, group: 'disabled',
      reenable: index === 2 ? null : { standing: 'allowed', sentence: '可以重新启用。' } } })) });
  await mountEditorialMemory(root, setup.renderer, vi.fn());
  const remove = async (id: string) => { click(root.querySelector(`[data-memory-item="${id}"]`)!, '删除…'); click(root, '确认删除'); await settle(); };
  await remove('row-0');
  expect(document.activeElement?.textContent).toBe(count === 1 ? '已启用的审阅偏好' : '重新启用');
  if (count === 3) { await remove('row-2'); expect(document.activeElement?.textContent).toBe('已停用的审阅偏好'); }
});

it('keeps another action refusal out of an open delete strip and retains re-enable focus', async () => {
  const root = host(); const setup = learning(); await mountEditorialMemory(root, setup.renderer, vi.fn());
  click(root.querySelector('[data-memory-item="active"]')!, '停用'); await settle();
  click(root.querySelector('[data-review-preference="legacy"]')!, '停用'); await settle();
  click(root.querySelector('[data-review-preference="legacy"]')!, '删除…');
  setup.api.reenableReviewPreference.mockRejectedValueOnce({ code: 'REVIEW_PREFERENCE_MERGED', message: '这条审阅偏好已并入另一条，不能单独重新启用。' });
  click(root.querySelector('[data-memory-item="active"]')!, '重新启用'); await settle();
  expect(root.querySelector('.review-preference-confirm')!.textContent).not.toContain('已并入');
  expect(root.querySelector('[role="status"]')!.textContent).toContain('已并入');
  expect(document.activeElement?.textContent).toBe('重新启用');
});

it.each([false, true])('says an action succeeded when its projection refresh failed (developer=%s)', async (developer) => {
  setTechnicalLayerVisible(developer); const root = host(); const { api, renderer } = learning();
  await mountEditorialMemory(root, renderer, vi.fn());
  api.inspectGlobalAgent.mockRejectedValue(new Error('read failed'));
  click(root.querySelector('[data-memory-item="active"]')!, '停用'); await settle();
  expect(root.querySelector('[role="status"]')!.textContent).toBe('记录已更新，请重新打开此页以读取最新状态。');
  expect(root.querySelector<HTMLInputElement>('[data-learning-enabled]')!.disabled).toBe(!developer);
  expect(root.querySelector('.review-preference-confirm')).toBeNull();
});

it.each(['memory', 'preference'])('omits a %s without lifecycle metadata and leaves the page usable', async (kind) => {
  const setup = learning(); const root = host();
  if (kind === 'memory') setup.setPage({ ...setup.getPage(), items: [{ ...setup.getPage().items[0]!, row: undefined }] } as unknown as EditorialLearningProjection);
  else setup.api.inspectGlobalAgent.mockImplementation(async () => ({ categories: [], books: [], directives: [], items: [{ kind: 'preference', itemId: 'missing', text: '缺少信息' }] }) as never);
  await mountEditorialMemory(root, setup.renderer, vi.fn());
  expect(root.textContent).toContain('无法读取更多审阅偏好。');
  expect(root.querySelector(`[data-${kind === 'memory' ? 'memory-item="active"' : 'review-preference="missing"'}]`)).toBeNull();
  expect(root.querySelector<HTMLInputElement>('[data-learning-enabled]')!.disabled).toBe(false);
  expect(root.querySelector('[data-preference-editor="new"]')).not.toBeNull();
});

// 0.7.9 review BUG-19: 编辑偏好 replaced the rule's controls with a form that had no way out but saving.
it.each(['取消', 'Escape'])('leaves 编辑偏好 by %s without saving, the controls back and 编辑偏好 in focus', async (way) => {
  const setup = learning(); const root = host(); await mountEditorialMemory(root, setup.renderer, vi.fn());
  for (const selector of ['[data-memory-item="active"]', '[data-review-preference="legacy"]']) {
    const controls = root.querySelector(`${selector} .preference-actions`)!;
    const before = Array.from(controls.children);
    click(controls, '编辑偏好');
    const form = controls.querySelector('form.preference-editor')!;
    const text = form.querySelector('textarea')!;
    expect([controls.children.length, document.activeElement === text, text.value.length > 0]).toEqual([1, true, true]);
    text.value = '改到一半的句子';
    if (way === '取消') click(form, '取消');
    else (text as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
    expect(Array.from(controls.children)).toEqual(before);
    expect(document.activeElement?.textContent).toBe('编辑偏好');
  }
  await settle();
  expect(setup.api.recordLearningSupervision).not.toHaveBeenCalled();
  // The form that adds a rule is always on the page and has nothing to go back to: it offers no 取消.
  expect(Array.from(root.querySelectorAll('[data-preference-editor="new"] button'), (button) => button.textContent)).toEqual(['新增并启用偏好']);
});

it('applies the refusal refresh and issues a fresh action id for each distinct press', async () => {
  const setup = learning(); const root = host(); await mountEditorialMemory(root, setup.renderer, vi.fn());
  const row = () => root.querySelector('[data-memory-item="active"]')!;
  click(row(), '停用'); await settle(); click(row(), '重新启用'); await settle();
  click(row(), '停用'); await settle(); click(row(), '重新启用'); await settle();
  expect(setup.api.reenableReviewPreference.mock.calls[0]![0].actionId).not.toBe(setup.api.reenableReviewPreference.mock.calls[1]![0].actionId);
  setup.api.deactivateEditorialMemory.mockImplementationOnce(async () => { setup.setPage({ ...setup.getPage(), items: [] }); throw { code: 'REVIEW_PREFERENCE_DELETED', message: '这条审阅偏好已经删除了。' }; });
  click(row(), '停用'); await settle(); expect(row()).toBeNull();
  expect(root.querySelector('[data-disabled-preferences]')).toBeNull();
});

it('ignores a late refusal after leaving the preference page', async () => {
  const setup = learning(); const root = host(); let reject!: (error: unknown) => void;
  setup.api.deactivateEditorialMemory.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await mountEditorialMemory(root, setup.renderer, vi.fn()); click(root.querySelector('[data-memory-item="active"]')!, '停用');
  const section = root.querySelector('section')!; const text = section.textContent; root.replaceChildren();
  reject({ code: 'REVIEW_PREFERENCE_DELETED', message: '这条审阅偏好已经删除了。' }); await settle();
  expect(section.textContent).toBe(text); expect(setup.api.inspectGlobalAgent).toHaveBeenCalledOnce();
});

it.each([
  ['reenable', 'LEARNING_SUPERVISION_STALE', '这条审阅偏好刚在别处改过，请重新查看后再操作。', '这条审阅偏好刚在别处改过，请重新查看后再操作。'],
  ['stop', 'LEARNING_SUPERVISION_STALE', '这条审阅偏好刚在别处改过，请重新查看后再操作。', '这条审阅偏好刚在别处改过，请重新查看后再操作。'],
])('shows a %s refusal and reads both owners', async (operation, code, message, displayed) => {
  const setup = learning(); const root = host(); await mountEditorialMemory(root, setup.renderer, vi.fn());
  const row = () => root.querySelector('[data-memory-item="active"]')!;
  if (operation === 'reenable') { click(row(), '停用'); await settle(); setup.api.reenableReviewPreference.mockRejectedValueOnce({ code, message }); }
  else setup.api.deactivateEditorialMemory.mockRejectedValueOnce({ code, message });
  const reads = setup.api.inspectGlobalAgent.mock.calls.length;
  click(row(), operation === 'reenable' ? '重新启用' : '停用'); await settle();
  expect(root.querySelector('[role="status"]')!.textContent).toBe(displayed);
  expect(setup.api.inspectGlobalAgent.mock.calls.length).toBe(reads + 1);
  expect(setup.api.inspectEditorialLearning).toHaveBeenCalledTimes(2);
});

it('explains both freeze histories while keeping the editor’s words and the offered recovery (#1616)', async () => {
  const setup = learning([{ schema: 'ai7.learning-supervision-directive/1', directiveId: ID, ordinal: 1, supersedes: null,
    recordedAt: AT, actor: 'editor', operationalScope: 'development-ci', operation: 'supervise', effect: 'freeze',
    targets: [{ itemId: 'legacy', revisionId: 'legacy-version' }], scope: { kind: 'house' }, categoryId: 'typos-and-usage', text: '暂停相关学习' }]);
  const page = setup.getPage();
  const current = { ...memory('active', 'frozen'), action: 'freeze' as const, title: '请保留“已冻结”三字' };
  setup.setPage({ ...page, items: [{ current, usable: false, history: [current], row: { ...page.items[0]!.row!, group: 'disabled',
    reenable: { standing: 'allowed', sentence: '可以重新启用，恢复到停用前的样子。' } } }] });
  const root = host(); await mountEditorialMemory(root, setup.renderer, vi.fn());
  const row = () => root.querySelector('[data-memory-item="active"]')!;
  for (const item of [row(), root.querySelector('[data-review-preference="legacy"]')!]) {
    expect(item.querySelector('details')!.textContent).toContain(`${localInstantLabel(AT)} · 已停用，并暂停相关学习`);
  }
  expect(row().querySelector('p')!.textContent).toBe(current.title);
  setTechnicalLayerVisible(true);
  const developer = host(); await mountEditorialMemory(developer, setup.renderer, vi.fn());
  expect(developer.querySelector('[data-memory-item="active"] details')!.textContent).toContain('v1 · 冻结');
  setTechnicalLayerVisible(false);
  setup.api.reenableReviewPreference.mockRejectedValueOnce({ code: 'LEARNING_SUPERVISION_STALE', message: '这条审阅偏好刚在别处改过，请重新查看后再操作。' });
  click(row(), '重新启用'); await settle();
  expect(root.querySelector('[role="status"]')!.textContent).toContain('这条审阅偏好刚在别处改过');
  expect(row().querySelector('details')!.textContent).toContain('已停用，并暂停相关学习');
  click(row(), '重新启用'); await settle();
  expect(root.querySelector('[role="status"]')!.textContent).toBe('已重新启用这条审阅偏好。');
  expect(row().querySelector('details')!.textContent).toContain('已停用，并暂停相关学习');
});

it('offers ordinary preference pagination and names a developer reactivation history step', async () => {
  const setup = learning(); const root = host(); setup.setPage({ ...setup.getPage(), nextItemOffset: 2 });
  await mountEditorialMemory(root, setup.renderer, vi.fn()); click(root, '更多审阅偏好'); await settle();
  expect(setup.api.inspectEditorialLearning).toHaveBeenLastCalledWith(expect.objectContaining({ itemOffset: 2 }));
  setTechnicalLayerVisible(true); const developer = host(); const page = setup.getPage();
  setup.setPage({ ...page, items: [{ ...page.items[0]!, history: [{ ...memory('active', 'active'), action: 'reactivate' as const }] }] });
  await mountEditorialMemory(developer, setup.renderer, vi.fn());
  expect(developer.querySelector('[data-memory-item="active"] details')!.textContent).toContain('重新启用');
});

it('puts candidates first, accepts and excludes them, disables memory and keeps ordinary metadata private', async () => {
  const root = host(); const { api, renderer } = learning();
  await mountEditorialMemory(root, renderer, vi.fn());
  expect(Array.from(root.querySelectorAll<HTMLElement>('[data-memory-item]'), (item) => item.dataset['memoryItem'])).toEqual(['candidate', 'active']);
  expect(root.textContent).toContain('错别字与规范用语');
  expect(root.querySelector('[data-memory-candidates] h4')!.textContent).toBe('待你确认的审阅偏好');
  expect(root.querySelector('[data-disabled-preferences]')).toBeNull();
  expect(root.querySelector('[data-preference-editor="new"]') !== null).toBe(true);
  expect(root.querySelector('[data-memory-candidate-form]')).toBeNull();
  expect(root.textContent).not.toMatch(/token|1–10|SHA|日志|candidate-version|active-version/iu);
  // Issue #1531: no raw time in ordinary mode; the history reads the local time.
  expect(root.querySelector('details')!.textContent).toContain(localInstantLabel(AT));
  expect(root.querySelector('details')!.textContent).not.toContain(AT);
  click(root.querySelector('[data-memory-item="candidate"]')!, '接受'); await settle();
  expect(api.acceptEditorialMemory).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'candidate', expectedVersionId: 'candidate-version' }));
  click(root.querySelector('[data-memory-item="candidate"]')!, '停用'); await settle();
  expect(root.querySelector('[data-disabled-preferences] [data-memory-item="candidate"]')!.textContent).toContain(`${localInstantLabel(AT)}停用`);
  const second = learning(); await mountEditorialMemory(host(), second.renderer, vi.fn());
  const candidate = document.body.querySelectorAll<HTMLElement>('[data-memory-item="candidate"]')[1]!;
  click(candidate, '排除'); await settle();
  expect(second.api.deactivateEditorialMemory).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'candidate' }));
  expect(document.body.querySelectorAll('[role="status"]')[1]!.textContent).toBe('已排除这条待确认的审阅偏好。');
});

it('keeps the local switch and legacy preference disable connected to their existing owners', async () => {
  const root = host(); const { api, renderer } = learning(); await mountEditorialMemory(root, renderer, vi.fn());
  const toggle = root.querySelector<HTMLInputElement>('[data-learning-enabled]')!;
  toggle.checked = false; (toggle as unknown as MiniElement).dispatchEvent({ type: 'change' }); await settle();
  expect(api.changeEditorialLearning).toHaveBeenCalledWith({ kind: 'switch', enabled: false, expectedEntries: 2 });
  expect(root.querySelector<HTMLInputElement>('[data-learning-enabled]')!.checked).toBe(false);
  click(root.querySelector('[data-review-preference="legacy"]')!, '停用'); await settle();
  expect(api.recordLearningSupervision).toHaveBeenCalledWith(expect.objectContaining({ operation: 'deactivate', targets: [{ itemId: 'legacy', revisionId: 'legacy-version' }] }));
  expect(root.querySelector('[data-disabled-preferences] [data-review-preference="legacy"]')!.textContent).toContain(`${localInstantLabel(AT)}停用`);
});

it('preserves the developer budget, signal synthesis and full memory lineage', async () => {
  setTechnicalLayerVisible(true); const root = host(); const { api, renderer } = learning();
  await mountEditorialMemory(root, renderer, vi.fn());
  expect(root.textContent).toContain('空闲时整理学习记录');
  expect(root.querySelector('[data-memory-candidate-form]')).not.toBeNull();
  expect(root.textContent).toContain('来源与版本历史');
  expect(root.textContent).toContain('信心 80%');
  expect(api.inspectGlobalAgent).toHaveBeenCalledOnce();
});

const feedback = (): FeedbackHistoryProjection => ({ books: [
  { bookId: 'a', title: '甲书', authors: [], editors: [], peopleVersions: [] },
  { bookId: 'b', title: '乙书', authors: [], editors: [], peopleVersions: [] },
], entries: [0, 1, 2].map((index) => ({ entryId: `entry-${index}`, bookId: index === 1 ? 'b' : 'a', origin: 'proposal-decision', dimension: null,
  signal: '拒绝', reason: '保留作者表达', reasonState: 'given', recordedAt: new Date(Date.parse(AT) - index * 1000).toISOString(), peopleVersion: 0,
  target: { kind: 'mark', bookId: 'a', manuscriptId: ID, branchId: ID, blockId: 'blk_' + 'a'.repeat(24), markId: ID, detached: false },
})), truncated: false });
it.each([false, true])('shows the ordinary two-filter rows and preserves all developer filters (developer=%s)', async (developer) => {
  setTechnicalLayerVisible(developer); const root = host(); const page = feedback();
  const api = { inspectFeedbackHistory: vi.fn(async () => page) }; const open = vi.fn(async () => {});
  await mountFeedbackHistory({ root, api, open, setStatus: vi.fn(), errorMessage: (_error, fallback) => fallback }).load();
  const controls = Array.from(root.querySelectorAll<HTMLElement>('[data-feedback-filter]'), (control) => control.dataset['feedbackFilter']);
  expect(controls).toEqual(developer ? ['book', 'origin', 'signal', 'author', 'editor'] : ['book', 'origin']);
  expect(root.querySelector('[id="feedback-group-by"]') === null).toBe(!developer);
  expect(root.querySelector('[id="feedback-filter-dimension"]') === null).toBe(!developer);
  expect(root.querySelector('[id="feedback-filter-from"]') === null).toBe(!developer);
  expect(root.querySelector('[id="feedback-filter-to"]') === null).toBe(!developer);
  if (!developer) {
    expect(Array.from(root.querySelectorAll('[id="feedback-filter-origin"] option'), (option) => option.textContent)).toEqual(['全部', '修改建议决定', '审阅处理', '分析反馈']);
    expect(Array.from(root.querySelectorAll<HTMLElement>('[data-entry-id]'), (item) => item.dataset['entryId'])).toEqual(['entry-0', 'entry-1', 'entry-2']);
    expect(root.querySelector('.feedback-entry-line')!.textContent).toContain('《甲书》 · 修改建议 · 拒绝');
    expect(root.querySelector('.feedback-entry-reason')!.textContent).toBe('你的原因：保留作者表达');
    click(root, '查看原处'); await settle(); expect(open).toHaveBeenCalledWith(page.entries[0]!.target, 'entry-0');
  }
  const book = root.querySelector<HTMLSelectElement>('[id="feedback-filter-book"]')!;
  if (developer) book.querySelector<HTMLButtonElement>('[data-filter-value="b"]')!.click();
  else { book.value = 'b'; (book as unknown as MiniElement).dispatchEvent({ type: 'change' }); }
  await settle();
  expect(api.inspectFeedbackHistory).toHaveBeenLastCalledWith(expect.objectContaining({ bookId: 'b', after: null, signal: null, author: null, editor: null }));
});

// Issue #1410 item 28: a new rule or memory starts on the narrowest scope that is really known — never a guessed Book.
const BOOK_A = '20000000-0000-4000-8000-00000000000a';
const BOOK_B = '20000000-0000-4000-8000-00000000000b';
const signal = (signalId: string, bookId: string) => ({
  signalId, kind: 'rejected', bookTitle: bookId === BOOK_A ? '甲书' : '乙书', recordedAt: AT, attribution: { authors: [], editors: [] },
  source: { bookId, decisionId: `${signalId}-decision`, revisionId: `${signalId}-revision`, journalSequence: 1 },
  memoryCandidate: { editorialDimension: 'typos-and-usage' }, currentEligibility: 'book', eligibility: { decisionId: null }, rewriteDistance: null,
}) as unknown as EditorialLearningProjection['signals'][number];
function scoped(books: Array<{ bookId: string; title: string }>, route: { bookId: string } | null, signals: EditorialLearningProjection['signals'] = []) {
  const { api, renderer } = learning();
  const base = (): EditorialLearningProjection => ({ basis: '', enabled: true, controlEntries: 2, excludedBooks: [], excludedMaterials: [], signals, items: [],
    nextSignalOffset: null, nextItemOffset: null, nextExclusionOffset: null, curation: { available: false, disclosure: '', envelope: null, passesUsed: 0, reservedTokens: 0, recentRuns: [] } } as unknown as EditorialLearningProjection);
  const create = vi.fn(async () => base());
  Object.assign(api, {
    inspectGlobalAgent: vi.fn(async () => ({ categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语' }], books, directives: [], items: [] })),
    getBookWorkbenchRoute: vi.fn(async () => route), createEditorialMemory: create,
  });
  if (signals.length > 0) api.inspectEditorialLearning.mockImplementation(async () => base());
  return { api, renderer, create };
}
const scopeOf = (root: HTMLElement) => root.querySelector<HTMLSelectElement>('[data-preference-editor="new"] select[aria-label="适用范围"]')!;

it('starts a new ordinary rule on the Book being worked on, saving it for that Book', async () => {
  const root = host(); const { api, renderer } = scoped([{ bookId: BOOK_A, title: '甲书' }, { bookId: BOOK_B, title: '乙书' }], { bookId: BOOK_B });
  await mountEditorialMemory(root, renderer, vi.fn());
  expect(scopeOf(root).value).toBe(BOOK_B);
  const text = root.querySelector<HTMLTextAreaElement>('[data-preference-editor="new"] textarea')!; text.value = '保留作者的短句';
  (root.querySelector('[data-preference-editor="new"]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await settle();
  expect(api.recordLearningSupervision).toHaveBeenCalledWith(expect.objectContaining({ operation: 'create', scope: { kind: 'book', bookId: BOOK_B } }));
});

it('keeps 全社 when no Book can be told: no working Book among several, or a working Book not listed', async () => {
  for (const route of [null, { bookId: '20000000-0000-4000-8000-0000000000ff' }]) {
    const root = host(); const { renderer } = scoped([{ bookId: BOOK_A, title: '甲书' }, { bookId: BOOK_B, title: '乙书' }], route);
    await mountEditorialMemory(root, renderer, vi.fn());
    expect(scopeOf(root).value).toBe('');
  }
  const only = host(); const single = scoped([{ bookId: BOOK_A, title: '甲书' }], null);
  await mountEditorialMemory(only, single.renderer, vi.fn());
  expect(scopeOf(only).value).toBe(BOOK_A);
});

it('scopes a developer memory candidate to its sources\' Book, and refuses sources from two Books under it', async () => {
  setTechnicalLayerVisible(true);
  const root = host(); const { create, renderer } = scoped([], null, [signal('s1', BOOK_A), signal('s2', BOOK_A), signal('s3', BOOK_B)]);
  await mountEditorialMemory(root, renderer, vi.fn());
  const form = root.querySelector('[data-memory-candidate-form]') as unknown as MiniElement;
  // The mini DOM has no constraint validation; the title is filled below, so the form is valid.
  Object.assign(form, { reportValidity: () => true });
  expect(root.querySelector<HTMLSelectElement>('[data-memory-candidate-form] select')!.value).toBe('book');
  const tick = (id: string) => { const box = root.querySelector<HTMLInputElement>(`[data-memory-source="${id}"]`)!; box.checked = true; (box as unknown as MiniElement).dispatchEvent({ type: 'change' }); };
  root.querySelector<HTMLInputElement>('[data-memory-candidate-form] input')!.value = '保留作者的短句';
  tick('s1'); tick('s3');
  form.dispatchEvent({ type: 'submit' }); await settle();
  expect(create).not.toHaveBeenCalled();
  expect(root.querySelector('[role="status"]')!.textContent).toContain('不止一本书');
  const untick = root.querySelector<HTMLInputElement>('[data-memory-source="s3"]')!; untick.checked = false; (untick as unknown as MiniElement).dispatchEvent({ type: 'change' });
  tick('s2');
  form.dispatchEvent({ type: 'submit' }); await settle();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ signalIds: ['s1', 's2'], applicability: { kind: 'book', bookId: BOOK_A } }));
});

// #1768: a preference's own content is never capped or cut by the page, and a refusal leaves it where the editor wrote it.
const refusedBy = (code: string, message: string) => Object.assign(new Error(message), { code });
const submit = async (form: Element) => { (form as unknown as { reportValidity(): boolean }).reportValidity = () => true; (form as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await settle(); };
const field = <T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(root: Element, name: string): T =>
  Array.from(root.querySelectorAll<T>('input, select')).find((node) => node.name === name)!;

it('sends a rule longer than 1,200 characters whole when it is created and when it is edited, and keeps it in its editor when refused', async () => {
  const root = host(); const { api, renderer, setPage, getPage } = learning(); await mountEditorialMemory(root, renderer, vi.fn());
  const fresh = () => root.querySelector('[data-preference-editor="new"]')!;
  const created = '书名、篇名一律用书名号，不用引号。'.repeat(80);
  expect(created.length).toBeGreaterThan(1_200);
  expect(fresh().querySelector('textarea')!.maxLength).toBe(-1);
  fresh().querySelector('textarea')!.value = created;
  fresh().querySelector<HTMLSelectElement>('select[aria-label="适用维度"]')!.value = 'typos-and-usage';
  api.recordLearningSupervision.mockRejectedValueOnce(refusedBy('LEARNING_SUPERVISION_INVALID', '学习指令无效。'));
  await submit(fresh());
  expect(root.querySelector('[role="status"]')!.textContent).toBe('无法更新学习记录，请重新查看。');
  expect(fresh().querySelector('textarea')!.value).toBe(created);
  expect(fresh().querySelector<HTMLSelectElement>('select[aria-label="适用维度"]')!.value).toBe('typos-and-usage');
  expect(document.activeElement).toBe(fresh().querySelector('textarea'));
  await submit(fresh());
  expect(api.recordLearningSupervision).toHaveBeenCalledTimes(2);
  for (const call of api.recordLearningSupervision.mock.calls as unknown as Array<[Parameters<RendererApi['recordLearningSupervision']>[0]]>) {
    expect(call[0]).toMatchObject({ operation: 'create', targets: [], categoryId: 'typos-and-usage', scope: { kind: 'house' }, text: created });
  }
  expect(root.querySelector('[role="status"]')!.textContent).toBe('已新增并启用，用于本社所有的书。');
  expect(fresh().querySelector('textarea')!.value).toBe('');
  // The next rule starts where this one was written, and the editor is ready for its words.
  expect(fresh().querySelector<HTMLSelectElement>('select[aria-label="适用维度"]')!.value).toBe('typos-and-usage');
  expect(document.activeElement).toBe(fresh().querySelector('textarea'));

  const row = () => root.querySelector('[data-memory-item="active"]')!;
  const editor = () => row().querySelector('[data-preference-editor="active"]')!;
  const edited = '统一术语：全书同一概念只用一个译名，首次出现时括注原文。'.repeat(60);
  expect(edited.length).toBeGreaterThan(1_200);
  row().querySelector<HTMLButtonElement>('[data-preference-edit]')!.click();
  expect(editor().querySelector('textarea')!.maxLength).toBe(-1);
  editor().querySelector('textarea')!.value = edited;
  api.recordLearningSupervision.mockRejectedValueOnce(refusedBy('LEARNING_SUPERVISION_INVALID', '学习指令无效。'));
  await submit(editor());
  // Refused: the row's editor is open again over the rule as it now stands, with every character the editor wrote.
  expect(root.querySelector('[role="status"]')!.textContent).toBe('无法更新学习记录，请重新查看。');
  expect(editor().querySelector('textarea')!.value).toBe(edited);
  expect(document.activeElement).toBe(editor().querySelector('textarea'));
  expect(editor().querySelector('[data-preference-draft-note]')).toBeNull();
  // Refused because the rule moved meanwhile: the row shows what it says now, the draft is kept beside a sentence saying so, and
  // only the next deliberate save names the new version.
  api.recordLearningSupervision.mockImplementationOnce(async () => {
    setPage({ ...getPage(), items: getPage().items.map((item) => item.current.itemId !== 'active' ? item
      : { ...item, current: { ...item.current, versionId: 'active-version-2', title: '别处改过的规则' }, row: { ...item.row!, pin: 'active-version-2' } }) });
    throw refusedBy('LEARNING_SUPERVISION_INVALID', '学习指令无效。');
  });
  await submit(editor());
  expect(api.recordLearningSupervision).toHaveBeenLastCalledWith(expect.objectContaining({ targets: [{ itemId: 'active', revisionId: 'active-version' }], text: edited }));
  expect(row().textContent).toContain('别处改过的规则');
  expect(editor().querySelector('[data-preference-draft-note]')!.textContent).toBe('这条审阅偏好在你编辑时有了变化，上面是它现在的内容；你写的内容仍在这里，请核对后再保存。');
  expect(editor().querySelector('textarea')!.value).toBe(edited);
  await submit(editor());
  expect(api.recordLearningSupervision).toHaveBeenLastCalledWith(expect.objectContaining({ operation: 'correct', targets: [{ itemId: 'active', revisionId: 'active-version-2' }], text: edited }));
});

it('never widens a refused rule to 本社 when its Book is gone after the refusal: the text stays and the scope is chosen again', async () => {
  const books = [{ bookId: BOOK_A, title: '甲书' }, { bookId: BOOK_B, title: '乙书' }];
  const root = host(); const { api, renderer } = scoped(books, { bookId: BOOK_B }); await mountEditorialMemory(root, renderer, vi.fn());
  const fresh = () => root.querySelector('[data-preference-editor="new"]')!;
  const written = '本书人名、地名一律从原书译法。'.repeat(90);
  fresh().querySelector('textarea')!.value = written;
  fresh().querySelector<HTMLSelectElement>('select[aria-label="适用维度"]')!.value = 'typos-and-usage';
  expect(scopeOf(root).value).toBe(BOOK_B);
  api.recordLearningSupervision.mockImplementationOnce(async () => { books.splice(1); throw refusedBy('LEARNING_SUPERVISION_INVALID', '学习指令无效。'); });
  await submit(fresh());
  expect(api.recordLearningSupervision).toHaveBeenLastCalledWith(expect.objectContaining({ scope: { kind: 'book', bookId: BOOK_B }, text: written }));
  // 乙书 is no longer offered. The scope is neither 本社 nor another Book: it asks, and saving waits for the answer.
  expect(Array.from(scopeOf(root).querySelectorAll('option'), (option) => option.textContent)).toEqual(['请重新选择适用范围', '本社', '本书：《甲书》']);
  expect(scopeOf(root).value).not.toBe(''); expect(scopeOf(root).value).not.toBe(BOOK_A);
  expect(scopeOf(root).getAttribute('aria-invalid')).toBe('true');
  expect(fresh().querySelector('[data-preference-draft-note]')!.textContent).toBe('原来选的适用范围已不在列表里，请重新选择后再保存。');
  expect(fresh().querySelector('textarea')!.value).toBe(written);
  expect(fresh().querySelector<HTMLSelectElement>('select[aria-label="适用维度"]')!.value).toBe('typos-and-usage');
  expect(document.activeElement).toBe(scopeOf(root));
  await submit(fresh());
  expect(api.recordLearningSupervision).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(scopeOf(root));
  scopeOf(root).value = BOOK_A; (scopeOf(root) as unknown as MiniElement).dispatchEvent({ type: 'change' });
  expect(scopeOf(root).getAttribute('aria-invalid')).toBeNull();
  await submit(fresh());
  expect(api.recordLearningSupervision).toHaveBeenLastCalledWith(expect.objectContaining({ operation: 'create', scope: { kind: 'book', bookId: BOOK_A }, text: written }));
});

const candidateSource = (over: Record<string, unknown> = {}) => ({ signalId: 'signal-1', bookTitle: '公开合成图书', kind: 'accepted', recordedAt: AT, attribution: { authors: [], editors: [] },
  source: { bookId: 'book-a', decisionId: 'decision-1', revisionId: 'revision-1', journalSequence: 1 }, eligibility: { decisionId: null }, currentEligibility: 'house',
  rewriteDistance: null, memoryCandidate: { editorialDimension: 'typos-and-usage', operationalScope: 'development-ci' }, ...over });

it('sends a candidate and a memory longer than 160 characters whole, and keeps the form and its chosen sources when refused', async () => {
  setTechnicalLayerVisible(true); const root = host(); const setup = learning();
  setup.setPage({ ...setup.getPage(), signals: [candidateSource()] } as unknown as EditorialLearningProjection);
  const create = vi.fn(async (_input: Parameters<RendererApi['createEditorialMemory']>[0]) => setup.getPage());
  await mountEditorialMemory(root, { ...setup.renderer, createEditorialMemory: create } as unknown as RendererApi, vi.fn());
  const content = '数字用法：公历世纪、年代、年、月、日用阿拉伯数字，夏历和干支纪年用汉字。'.repeat(6);
  expect(content.length).toBeGreaterThan(160);

  const form = () => root.querySelector('[data-memory-candidate-form]')!;
  const source = () => root.querySelector<HTMLInputElement>('[data-memory-source="signal-1"]')!;
  expect(field(form(), 'candidate-title').maxLength).toBe(-1);
  source().checked = true; (source() as unknown as MiniElement).dispatchEvent({ type: 'change' });
  field(form(), 'candidate-title').value = content; field<HTMLSelectElement>(form(), 'candidate-scope').value = 'house'; field(form(), 'candidate-confidence').value = '70';
  create.mockRejectedValueOnce(refusedBy('EDITORIAL_LEARNING_INVALID', '学习记录已变化或不可用，请重新查看。'));
  await submit(form());
  expect(root.querySelector('[role="status"]')!.textContent).toBe('学习记录已变化或不可用，请重新查看。');
  expect(field(form(), 'candidate-title').value).toBe(content);
  expect(field<HTMLSelectElement>(form(), 'candidate-scope').value).toBe('house');
  expect(field(form(), 'candidate-confidence').value).toBe('70');
  expect((form().closest('details') as HTMLDetailsElement).open).toBe(true);
  expect(source().checked).toBe(true);
  await submit(form());
  expect(create).toHaveBeenCalledTimes(2);
  for (const call of create.mock.calls) expect(call[0]).toMatchObject({ schema: 'ai7.global-editorial-memory/2', signalIds: ['signal-1'], applicability: { kind: 'house' }, title: content, confidence: .7 });

  // 记忆标题 is that memory's whole rule: it goes whole too. 编辑维度 is a label and keeps its limit.
  const row = () => root.querySelector('[data-learning-signal="signal-1"]')!;
  row().querySelector<HTMLButtonElement>('[data-memory-action="new"]')!.click();
  expect(field(row(), 'memory-title').maxLength).toBe(-1);
  expect(field(row(), 'memory-dimension').maxLength).toBe(80);
  field(row(), 'memory-title').value = content; field(row(), 'memory-dimension').value = '数字用法'; field(row(), 'memory-confidence').value = '60';
  create.mockRejectedValueOnce(refusedBy('EDITORIAL_LEARNING_INVALID', '学习记录已变化或不可用，请重新查看。'));
  await submit(row().querySelector('.memory-create-form')!);
  expect(root.querySelector('[role="status"]')!.textContent).toBe('学习记录已变化或不可用，请重新查看。');
  expect([field(row(), 'memory-title').value, field(row(), 'memory-dimension').value, field(row(), 'memory-confidence').value]).toEqual([content, '数字用法', '60']);
  await submit(row().querySelector('.memory-create-form')!);
  expect(create).toHaveBeenLastCalledWith({ clientMemoryId: expect.any(String), signalId: 'signal-1', title: content, editorialDimension: '数字用法', confidence: .6 });
});

it('unchecks a chosen source that changed while a candidate was refused, says so, and sends nothing for it', async () => {
  setTechnicalLayerVisible(true); const root = host(); const setup = learning();
  setup.setPage({ ...setup.getPage(), signals: [candidateSource()] } as unknown as EditorialLearningProjection);
  const create = vi.fn(async (_input: Parameters<RendererApi['createEditorialMemory']>[0]) => setup.getPage());
  await mountEditorialMemory(root, { ...setup.renderer, createEditorialMemory: create } as unknown as RendererApi, vi.fn());
  const form = () => root.querySelector('[data-memory-candidate-form]')!;
  const source = root.querySelector<HTMLInputElement>('[data-memory-source="signal-1"]')!;
  source.checked = true; (source as unknown as MiniElement).dispatchEvent({ type: 'change' });
  field(form(), 'candidate-title').value = '统一数字用法';
  // Between the submit and its refusal the source was excluded elsewhere: the list read again no longer offers it.
  create.mockImplementationOnce(async () => {
    setup.setPage({ ...setup.getPage(), signals: [candidateSource({ currentEligibility: 'excluded', memoryCandidate: null })] } as unknown as EditorialLearningProjection);
    throw refusedBy('EDITORIAL_LEARNING_INVALID', '学习记录已变化或不可用，请重新查看。');
  });
  await submit(form());
  expect(root.querySelector('[role="status"]')!.textContent).toBe('学习记录已变化或不可用，请重新查看。 有 1 条所选来源已有变化或不在当前列表里，已取消勾选，请重新确认。');
  expect(root.querySelector('[data-memory-source="signal-1"]')).toBeNull();
  expect(field(form(), 'candidate-title').value).toBe('统一数字用法');
  await submit(form());
  expect(create).toHaveBeenCalledOnce();
  expect(root.querySelector('[role="status"]')!.textContent).toBe('请选择 1–10 条同一审阅类别、符合适用范围的来源。');
});

it('says where a rule for a person is used once it is saved, keeps that person chosen, and never calls a rule used nowhere enabled', async () => {
  const root = host(); const { api, renderer } = learning(), person = { role: 'author' as const, signature: { bookId: BOOK_A, name: '林野' } };
  let books: string[] = [], words: string[] = ['合成旧规则'];
  Object.assign(api, { inspectGlobalAgent: vi.fn(async () => ({ categories: [{ categoryId: 'typos-and-usage', label: '用语' }], books: [{ bookId: BOOK_A, title: '甲书' }], directives: [],
    people: [{ ...person, names: ['林野'], books: ['甲书', '乙书'], unclear: [] }],
    items: words.map((text) => ({ kind: 'preference', itemId: text, revisionId: text, categoryId: 'typos-and-usage', bookId: null, text, state: 'active', lineage: [],
      person: { role: 'author', personId: 'p', attachedAt: AT }, reach: { names: books.length === 0 ? [] : ['林野'], books, unclear: [] },
      row: { group: 'enabled', changedAt: AT, origin: 'editor', reenable: null, pin: text, pausedInUse: false } })) })) });
  await mountEditorialMemory(root, renderer, vi.fn());
  expect(root.querySelector('[data-review-preference]')!.querySelectorAll('p')[1]!.textContent).toBe('用语 · 作者 · 现在没有用在任何书上，请重新选择它属于谁');
  const chosen = scopeOf(root).querySelectorAll('option')[2]!.value;
  scopeOf(root).value = chosen;
  root.querySelector<HTMLSelectElement>('[data-preference-editor="new"] select[aria-label="适用维度"]')!.value = 'typos-and-usage';
  root.querySelector<HTMLTextAreaElement>('[data-preference-editor="new"] textarea')!.value = '合成新规则';
  books = ['甲书', '乙书']; words = ['合成旧规则', '合成新规则'];
  await submit(root.querySelector('[data-preference-editor="new"]')!);
  expect(root.querySelector('[role="status"]')!.textContent).toBe('已新增并启用，用于《甲书》、《乙书》。');
  expect(scopeOf(root).value).toBe(chosen);
  expect(root.querySelector('[data-preference-editor="new"] [data-preference-reach]')!.textContent).toContain('保存后用于《甲书》、《乙书》');
  expect(root.querySelector('[data-review-preference]')!.querySelectorAll('p')[1]!.textContent).toBe('用语 · 作者：林野 · 用于《甲书》、《乙书》 · 已启用');
});
