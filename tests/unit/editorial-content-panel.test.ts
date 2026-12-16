import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { editorialContentPanel } from '../../src/renderer/editorial-content.js';
import type { EditorialContentGroupView, EditorialContentView } from '../../src/shared/protocol/editorial-content.js';
import { installMiniDom } from '../support/mini-dom.js';

const book = { bookId: 'first', title: '合成甲书' };
function view(sequence: number, changes: Partial<EditorialContentGroupView> = {}): EditorialContentView {
  return { language: 'zh-CN', sequence, sources: [], distribution: { cleared: false, gaps: [] }, groups: [{
    groupId: 'K03', title: '揭示时机', state: 'ready', version: 2, digest: '', files: [], requires: [], applicability: '通读时核对',
    exceptions: ['保留悬念'], gaps: [], update: null, rules: [{ ruleId: 'test', version: 1, title: '线索',
      applies: '有前文依据', exclusions: ['证言'], enabled: true, decidedBy: 'house', limit: 'advisory' }], ...changes,
  }] };
}
let restore: () => void;
beforeEach(() => { restore = installMiniDom(); });
afterEach(() => restore());

function mount(api: Parameters<typeof editorialContentPanel>[0], scope: typeof book | null = book) {
  const root = editorialContentPanel(api, scope);
  document.body.append(root);
  return root;
}
function toggle(root: HTMLDetailsElement) {
  root.open = !root.open;
  root.dispatchEvent({ type: 'toggle' } as Event);
}
const control = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('[data-content-choice="K03"]')!;
const status = (root: HTMLElement) => root.querySelector('[role="status"]')!.textContent;

it('reads on expansion, keeps keyboard focus on the saved choice and closes one level at a time outside composition', async () => {
  const inspect = vi.fn().mockResolvedValue(view(7));
  const save = vi.fn().mockResolvedValue(view(8, { state: 'disabled' }));
  const root = mount({ inspectEditorialContent: inspect, chooseEditorialContent: save });
  expect(inspect).not.toHaveBeenCalled();
  const summary = root.querySelector('summary')!;
  summary.focus();
  toggle(root);
  await Promise.resolve();
  expect(inspect).toHaveBeenCalledWith({ bookId: book.bookId });
  expect(document.activeElement).toBe(summary);
  expect(root.textContent).toContain('只用于《合成甲书》');
  expect(root.textContent).toContain('已有审阅以启动时保存的版本和选择为准');
  expect(root.textContent).toContain('本社选择 · 已启用 · 仅提示');
  root.querySelector('details')!.open = true;
  const first = control(root);
  first.focus();
  first.click();
  first.click();
  await Promise.resolve();
  expect(save).toHaveBeenCalledExactlyOnceWith({ bookId: book.bookId, groupId: 'K03', version: 2, ruleId: null,
    action: 'disable', expectedSequence: 7, reason: '' });
  const next = control(root);
  expect([document.activeElement === next, next.textContent, root.querySelector('details')!.open]).toEqual([true, '仅本书启用整组', true]);
  const escape = (isComposing: boolean) => document.activeElement!.dispatchEvent({ type: 'keydown', bubbles: true, key: 'Escape', isComposing } as KeyboardEvent);
  escape(true);
  expect(root.querySelector('details')!.open).toBe(true);
  escape(false);
  expect(document.activeElement === root.querySelector('details')!.querySelector('summary')).toBe(true);
  expect(root.open).toBe(true);
  escape(false);
  expect([root.open, document.activeElement === summary]).toEqual([false, true]);
});

it('keeps an unavailable or withdrawn version read-only and explains how to recover from a failed read', async () => {
  const inspect = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(view(2, {
    state: 'isolated', gaps: [{ code: 'RIGHTS_MISSING', groupId: 'K03', ruleId: null, message: '没有使用权依据。' }],
  })).mockResolvedValueOnce(view(3, { state: 'withdrawn' }));
  const root = mount({ inspectEditorialContent: inspect, chooseEditorialContent: vi.fn() }, null);
  toggle(root);
  await Promise.resolve();
  expect(status(root)).toContain('重新读取');
  const retry = root.querySelector('button')!;
  retry.click();
  await Promise.resolve();
  expect(root.textContent).toContain('没有使用权依据');
  expect(root.querySelector('details')!.querySelector('button')).toBeNull();
  retry.click();
  await Promise.resolve();
  expect(root.textContent).toContain('这一版无法重新启用');
  expect(root.querySelector('details')!.querySelector('button')).toBeNull();
});

it('discards superseded reads, delayed saves and detached controls without changing another Book or stealing focus', async () => {
  const read = Promise.withResolvers<EditorialContentView>();
  const save = Promise.withResolvers<EditorialContentView>();
  const api = { inspectEditorialContent: vi.fn().mockReturnValueOnce(read.promise).mockResolvedValue(view(3)),
    chooseEditorialContent: vi.fn().mockReturnValue(save.promise) };
  const root = mount(api);
  toggle(root);
  toggle(root);
  toggle(root);
  await Promise.resolve();
  read.resolve(view(1, { state: 'withdrawn' }));
  await read.promise;
  const old = control(root);
  old.click();
  root.remove();
  const second = mount(api, { bookId: 'second', title: '合成乙书' });
  toggle(second);
  await Promise.resolve();
  const input = document.createElement('input');
  document.body.append(input);
  input.value = '仍在编辑';
  input.focus();
  old.click();
  save.resolve(view(4, { state: 'disabled' }));
  await save.promise;
  expect(api.chooseEditorialContent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedSequence: 3, bookId: 'first' }));
  expect(api.inspectEditorialContent).toHaveBeenLastCalledWith({ bookId: 'second' });
  expect([status(second), control(second).textContent, input.value, document.activeElement === input]).toEqual(['', '仅本书停用整组', '仍在编辑', true]);
  expect(status(root)).not.toContain('已停用');
});

it('requires a fresh inspection after a rejected or unconfirmed write and never retries a change by itself', async () => {
  const save = vi.fn().mockRejectedValueOnce({ code: 'SERVICE_INTERRUPTED', message: '服务已中断。' }).mockResolvedValueOnce(view(3));
  const root = mount({ inspectEditorialContent: async () => view(2), chooseEditorialContent: save });
  toggle(root);
  await Promise.resolve();
  const choice = control(root);
  choice.focus();
  choice.click();
  await Promise.resolve();
  expect(status(root)).toContain('服务已中断');
  expect(document.activeElement).toBe(root.querySelector('button'));
  choice.click();
  root.querySelector('button')!.click();
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
  control(root).click();
  await Promise.resolve();
  expect(status(root)).toContain('无法确认');
  expect(status(root)).not.toContain('已停用');
});
