import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RendererApi } from '../../src/shared/protocol.js';
import { manuscriptWorkbench } from '../../src/renderer/manuscript-workbench.js';
import { installMiniDom, type MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); });
afterEach(() => restore());

const seat = { bookId: 'book', manuscriptId: 'main', branchId: 'branch' };
const target = { ...seat, reviewRunId: 'run' };
const scope = { ...target, revisionId: 'revision' };

it('restores the chosen delivery view on the current manuscript revision and review', async () => {
  const target = { bookId: scope.bookId, revisionId: scope.revisionId, runId: scope.reviewRunId };
  const resume = { view: 'chapter', audience: 'editorial' } as const;
  const readDeliveryDraft = vi.fn<RendererApi['readDeliveryDraft']>(async () => ({
    key: { ...target, ...resume }, ledgerRevision: 2, version: 1, points: [], exports: [], comparison: [], canUndo: false,
    status: { current: true, ledgerRevision: 2, revisionLabel: '初稿', gaps: [], pending: [] },
  }));
  const host = manuscriptWorkbench({ readDeliveryDraft } as unknown as RendererApi);
  const draft = host.mountDelivery(document.createElement('div'), target, resume);
  expect(await draft.ready).toBe(true);
  expect(readDeliveryDraft).toHaveBeenCalledExactlyOnceWith({ ...target, ...resume });
  expect(draft.place()).toEqual(resume);
  expect(await draft.flush()).toBe(true);
  draft.destroy();
});

it('keeps the selected light edit on its reviewed text through preview, confirmation and undo', async () => {
  const row = { id: 'one', blockId: 'block', fromGrapheme: 1, toGrapheme: 3, paragraph: 1,
    original: '、、', proposed: '、', basis: '标点重复', exclusion: null };
  const change = { ...scope, newRevisionId: 'after', workingDigest: 'saved', stepId: 'step', effectId: 'effect',
    ledgerRevisionId: 'ledger', journalSequence: 1, changes: [{ ...row, markId: 'mark', resultingFromGrapheme: 1, resultingToGrapheme: 2 }] };
  const previewLightEdit = vi.fn<RendererApi['previewLightEdit']>(async () => ({
    previewId: 'preview', revisionLabel: '初稿', rows: [row], batchUnavailable: null, gaps: [],
  })).mockRejectedValueOnce({ code: 'LIGHT_EDIT_SOURCE', message: '请先打开这次全面审阅的底账。' });
  const prepareLightEdit = vi.fn<RendererApi['prepareLightEdit']>(async () => ({ confirmationId: 'confirm', selected: [row] }));
  let locked = false;
  const confirmLightEdit = vi.fn<RendererApi['confirmLightEdit']>(async () => { expect(locked).toBe(true); return change; });
  const undoManuscript = vi.fn<RendererApi['undoManuscript']>(async () => {
    expect(locked).toBe(true);
    return { action: 'undo', branchId: seat.branchId, revisionId: 'undo', revisionLabel: '撤销后', workingDigest: 'restored',
      journalSequence: 2, commandGroupId: null, completionLabel: '整批已撤销', canUndo: false, canRedo: true,
      stepLabel: '终校核红', anchorBlockId: 'block', paragraph: 1, blocked: false };
  });
  const host = manuscriptWorkbench({ previewLightEdit, prepareLightEdit, confirmLightEdit, undoManuscript } as unknown as RendererApi);
  const changed = vi.fn(async () => { expect(locked).toBe(false); });
  const restoreSelection = vi.fn();
  const view = host.mountLightEdit(scope, {
    scope: seat, ready: () => !locked, changed, locate: vi.fn(), rememberSelection: () => restoreSelection,
    async locked(write) {
      locked = true;
      try { return await write(); } finally { locked = false; }
    },
  });
  const panel = view.panel as unknown as MiniElement;
  const click = (name: string) => panel.querySelectorAll('button').find(b => b.textContent.startsWith(name))!.click();
  await view.preview();
  expect(previewLightEdit).toHaveBeenCalledExactlyOnceWith(target);
  expect(panel.textContent).toContain('请先打开这次全面审阅的底账');
  expect(prepareLightEdit).not.toHaveBeenCalled();
  click('重新预览');
  await vi.waitFor(() => expect(panel.querySelector('input')).not.toBeNull());
  const box = panel.querySelector('input')!;
  box.checked = true;
  box.dispatchEvent({ type: 'change' });
  click('重新核对所选项');
  await vi.waitFor(() => expect(view.panel.textContent).toContain('确认将'));
  expect(prepareLightEdit).toHaveBeenCalledExactlyOnceWith({ ...target, previewId: 'preview', selectedIds: ['one'] });
  expect(confirmLightEdit).not.toHaveBeenCalled();
  click('确认将');
  await vi.waitFor(() => expect(view.panel.textContent).toContain('整批撤销'));
  expect(confirmLightEdit).toHaveBeenCalledExactlyOnceWith({ ...target, confirmationId: 'confirm' });
  expect(changed).toHaveBeenCalledWith(change, 'applied');
  click('整批撤销');
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(change, 'undone'));
  expect(restoreSelection).toHaveBeenCalledOnce();
  expect(undoManuscript).toHaveBeenCalledExactlyOnceWith({
    manuscriptId: scope.manuscriptId, branchId: scope.branchId, expectedWorkingDigest: 'saved', expectedStepId: 'step',
  });
  view.dispose();
});
