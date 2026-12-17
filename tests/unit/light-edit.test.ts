import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderLightEdit, type LightEditHost } from '../../src/renderer/light-edit.js';
import { setTechnicalLayerVisible, technicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { LightEditChange, LightEditRow } from '../../src/shared/protocol/light-edit.js';
import { installMiniDom, type MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); });
afterEach(() => restore());
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function mount() {
  const scope = { bookId: 'b', manuscriptId: 'm', branchId: 'main', reviewRunId: 'run', revisionId: 'r1' };
  const rows: LightEditRow[] = [1, 2, 3].map(n => ({
    id: String(n), blockId: 'block', fromGrapheme: n * 3, toGrapheme: n * 3 + 2, paragraph: 4,
    original: n === 3 ? null : '、、', proposed: '、', basis: '普通列举', exclusion: n === 3 ? '同文有多处' : null,
  }));
  const change: LightEditChange = { ...scope, newRevisionId: 'r2', workingDigest: 'after', journalSequence: 1,
    ledgerRevisionId: 'ledger', stepId: 'step', effectId: 'effect',
    changes: [{ ...rows[0]!, markId: 'mark', resultingFromGrapheme: 3, resultingToGrapheme: 4 }] };
  const selection = vi.fn();
  const host = {
    scope, ready: vi.fn(() => true), locate: vi.fn(), changed: vi.fn(async () => {}), rememberSelection: () => selection,
    errorMessage: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback,
    preview: vi.fn<LightEditHost['preview']>(async () => ({ previewId: 'preview', revisionLabel: 'r1', rows, batchUnavailable: null,
      gaps: [{ groupId: 'K02' as const, ruleId: 'SPACE-01', code: 'TERMS_MISSING' as const, message: '未确认术语，未检查词间空格。' }] })),
    prepare: vi.fn(async ({ selectedIds }) => ({ confirmationId: 'confirmation', selected: rows.filter(row => selectedIds.includes(row.id)) })),
    confirm: vi.fn(async () => change), readAgreement: vi.fn(), recordAgreement: vi.fn(), inspectApplyReceipt: vi.fn<LightEditHost['inspectApplyReceipt']>(),
    getManuscriptApplyOutcome: vi.fn<LightEditHost['getManuscriptApplyOutcome']>(async () => ({ state: 'not-committed', application: null })),
    undoManuscript: vi.fn<LightEditHost['undoManuscript']>(async () => ({ action: 'undo', branchId: 'main', revisionId: 'r2', revisionLabel: 'r2',
      journalSequence: 2, workingDigest: 'undo', commandGroupId: null, completionLabel: '已撤销本批', canUndo: false,
      canRedo: true, stepLabel: '终校核红', anchorBlockId: 'block', paragraph: 4, blocked: false })),
  } satisfies LightEditHost;
  const view = renderLightEdit(host);
  await view.preview();
  const panel = view.panel as unknown as MiniElement;
  const button = (text: string) => panel.querySelectorAll('button').find(b => b.textContent.includes(text))!;
  function toggle(index: number) {
    const input = panel.querySelectorAll('input')[index]!;
    input.checked = !input.checked;
    input.dispatchEvent({ type: 'change' });
  }
  return { host, panel, button, toggle, selection, view };
}

it('shows the reviewed evidence, sends just checked identities, confirms separately and restores selection on a pinned undo', async () => {
  const { host, button, panel, toggle, selection } = await mount();
  expect(panel.textContent).toContain('第 4 段，第 4 字起');
  expect(panel.textContent).toContain('原字「、、」');
  expect(panel.textContent).toContain('拟改为「、」');
  expect(panel.textContent).toContain('普通列举');
  expect(panel.textContent).toContain('未确认术语，未检查词间空格。');
  expect(panel.querySelectorAll('li')[2]!.textContent).not.toContain('原字');
  expect(panel.textContent).toContain('同文有多处');
  expect(panel.querySelectorAll('input')[2]!.disabled).toBe(true);
  expect(button('重新核对').disabled).toBe(true);
  toggle(0); toggle(1); toggle(1);
  button('重新核对').click();
  await settle();
  expect(host.prepare).toHaveBeenCalledWith({ previewId: 'preview', selectedIds: ['1'] });
  expect(host.confirm).not.toHaveBeenCalled();
  expect(panel.querySelectorAll('li')).toHaveLength(1);
  button('确认将 1 处修改写入稿件').click();
  await settle();
  expect(host.confirm).toHaveBeenCalledWith('confirmation');
  expect(selection).not.toHaveBeenCalled();
  button('整批撤销').click();
  await settle();
  expect(host.undoManuscript).toHaveBeenCalledWith({ manuscriptId: 'm', branchId: 'main', expectedWorkingDigest: 'after', expectedStepId: 'step' });
  expect(selection).toHaveBeenCalledOnce();
  expect(panel.textContent).toContain('已撤销本批');
});

it('keeps every unavailable check visible instead of presenting an empty preview', async () => {
  const { host, panel, view } = await mount();
  host.preview.mockRejectedValueOnce({ code: 'EDITORIAL_CONTENT_UNAVAILABLE', gaps: [{ message: '版本已撤回。' }, { message: '缺少依赖。' }] });
  await view.preview();
  expect(panel.textContent).toContain('版本已撤回。缺少依赖。');
  expect(panel.textContent).not.toContain('共 0 处');
  expect(panel.querySelectorAll('input')).toHaveLength(0);
});

it('allows locating original words for individual review when the source cannot establish protected ranges', async () => {
  const { host, panel, view, button } = await mount();
  const shown = await host.preview();
  const reason = '原稿段落样式无法核对，请逐条查看。';
  host.preview.mockResolvedValueOnce({ ...shown, batchUnavailable: reason, rows: shown.rows.map(row => ({ ...row, exclusion: reason })) });
  await view.preview();
  expect(panel.textContent).toContain(reason);
  expect(panel.querySelectorAll('input').every(box => box.disabled)).toBe(true);
  expect(button('重新核对').disabled).toBe(true);
  button('查看本处').click();
  expect(host.locate).toHaveBeenCalledWith(expect.objectContaining({ original: '、、', fromGrapheme: 3 }));
});

it('leaves composition and keyboard events alone and invalidates a confirmation if input is pending', async () => {
  const { host, panel, button, toggle } = await mount();
  toggle(0);
  button('重新核对').click();
  await settle();
  host.ready.mockReturnValue(false);
  for (const type of ['compositionstart', 'keydown', 'beforeinput', 'input']) {
    const event = { type, key: 'Enter', isComposing: true, defaultPrevented: false };
    panel.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  button('确认将').click();
  expect(host.confirm).not.toHaveBeenCalled();
  expect(panel.textContent).toContain('重新预览');
});

it('checks a refused Apply by its original identity and never retries the remaining selection', async () => {
  const { host, panel, button, toggle } = await mount();
  host.confirm.mockRejectedValueOnce(new Error('本处已锁定'));
  toggle(0); toggle(1);
  button('重新核对').click();
  await settle();
  button('确认将').click();
  await settle();
  expect(host.getManuscriptApplyOutcome).toHaveBeenCalledWith({ manuscriptId: 'm', branchId: 'main', clientEffectId: 'confirmation' });
  expect(host.confirm).toHaveBeenCalledOnce();
  expect(host.changed).not.toHaveBeenCalled();
  expect(panel.textContent).toContain('本处已锁定');
  expect(panel.textContent).toContain('重新预览');
});

it.each([false, true])('asks to recheck an unresolved edit without submitting it again (technical layer %s)', async (technical) => {
  const previous = technicalLayerVisible;
  setTechnicalLayerVisible(technical);
  try {
    const { host, panel, button, toggle } = await mount();
    host.confirm.mockRejectedValueOnce(new Error('没有收到回复'));
    host.getManuscriptApplyOutcome.mockRejectedValueOnce(new Error('暂时无法核对'));
    toggle(0);
    button('重新核对').click();
    await settle();
    button('确认将').click();
    await settle();
    expect(panel.querySelector('[role="status"]')!.textContent).toBe(technical ? '结果待确认，请查看应用凭据。' : '修改是否生效待确认，请先重新核对原来的修改结果。');
    expect(host.inspectApplyReceipt).toHaveBeenLastCalledWith(expect.objectContaining({ clientEffectId: 'confirmation', recovery: 'unresolved' }));
    expect(host.confirm).toHaveBeenCalledOnce();
    expect(host.changed).not.toHaveBeenCalled();
  } finally { setTechnicalLayerVisible(previous); }
});
