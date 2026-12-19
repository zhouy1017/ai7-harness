import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { manuscriptWorkbench } from '../../src/renderer/manuscript-workbench.js';
import type { RendererApi } from '../../src/shared/protocol.js';
import type { ReturnedReviewRendererApi, ReturnedReviewView } from '../../src/shared/protocol/returned-review.js';
import { installMiniDom, type MiniElement } from '../support/mini-dom.js';
import { installPreactDom } from '../support/preact-dom.js';
import { bench, key as keyboard, ledgerOf, runOf, settled, workspaceOf, type Bench } from '../support/review-workbench.js';
import type { ContinuationInspection } from '../../src/shared/protocol/returned-continuation.js';
import type { DeliveryDraft } from '../../src/shared/protocol/delivery-drafts.js';

let restore: () => void;
let made: Bench;
beforeEach(() => { restore = installMiniDom(); installPreactDom(); });
afterEach(() => { made.surface.destroy(); restore(); });

const bookId = 'book-a';
const records: ReturnedReviewView = {
  bookId, confirmations: [],
  deliveries: [{ exportId: 'sent', fileName: '提纲.docx', deliveredAt: '2026-10-01T23:49:00.000Z', revisionId: 'old', revisionLabel: '上稿', reviewRunId: 'first' }],
  returns: [{ reimportRecordId: 'back', fileName: '改稿.docx', importedAt: '2026-10-02', revisionId: 'revision-1', revisionLabel: '新稿', lineageConfirmed: false }],
};
const key = { bookId, exportId: 'sent', reimportRecordId: 'back', revisionId: 'revision-1' };
const saved = { ...key, revisionId: 'imported', latestRevisionId: 'revision-1', confirmationId: 'confirmed', confirmedAt: '2026-11-01',
  state: 'standing' as const, doubts: [], problem: null, withdrawn: null, reviews: [] };
const standing: ReturnedReviewView = { ...records, returns: [{ ...records.returns[0]!, lineageConfirmed: true }], confirmations: [saved] };
async function open(api: Partial<RendererApi & ReturnedReviewRendererApi>, view: 'preact' | 'native' = 'preact', run = runOf()) {
  const bindings = manuscriptWorkbench({ inspectReturnedReview: async () => records, ...api } as RendererApi);
  made = bench({ view, host: { returned: bindings.returned, mountDelivery: (root, scope) => bindings.mountDelivery(root, scope, undefined) },
    review: () => workspaceOf({ run }), commands: { ledger: { read: async () => ledgerOf([]), decide: vi.fn() } } });
  made.surface.start();
  await settled();
}
async function press(selector: string) { made.find(selector).click(); await settled(); }

it.each(['native', 'preact'] as const)('opens the return instead of a second delivery and never infers consent from a single pair in %s', async view => {
  const previewReturnedLink = vi.fn(async () => ({ key, standing: null, problems: [], doubts: [{ code: 'lineage-unconfirmed' as const, detail: '来源关系未确认' }] }));
  const confirmReturnedLink = vi.fn(async () => records);
  await open({ previewReturnedLink, confirmReturnedLink }, view);
  expect(made.find('[data-lead-action]').textContent).toBe('对照上稿');
  await press('[data-lead-action]');
  expect(made.find('[data-returned="delivery"]').textContent).not.toContain('T23:49:00');
  expect(previewReturnedLink).not.toHaveBeenCalled();
  expect(made.root.querySelectorAll('[data-workbench-tab]')).toHaveLength(3);
  await press('[data-returned="delivery"]');
  await press('[data-returned="return"]');
  await press('[data-returned="preview-link"]');
  expect(previewReturnedLink).toHaveBeenCalledExactlyOnceWith(key);
  expect(made.text()).toContain('来源关系未确认');
  expect(confirmReturnedLink).not.toHaveBeenCalled();
  await press('[data-returned="confirm-link"]');
  expect(confirmReturnedLink).toHaveBeenCalledExactlyOnceWith({ ...key, doubts: ['lineage-unconfirmed'], clientCommandId: expect.any(String) });
});

it.each(['native', 'preact'] as const)('can import a missing return from the secondary entry in %s without sending or confirming', async view => {
  const confirmReturnedLink = vi.fn();
  await open({ inspectReturnedReview: async () => ({ ...records, returns: [] }), confirmReturnedLink }, view);
  expect(made.find('[data-lead-action]').textContent).toBe('整理交付');
  const entry = made.find('[data-returned="open"]');
  expect([entry.textContent, entry.hidden]).toEqual(['返稿对照', false]);
  entry.click(); await settled();
  expect(made.text()).toContain('提纲已送达，尚未导入返稿');
  expect(made.host.reimport).not.toHaveBeenCalled();
  await press('[data-returned="import"]');
  expect(made.host.reimport).toHaveBeenCalledExactlyOnceWith('return');
  expect(confirmReturnedLink).not.toHaveBeenCalled();
  expect(made.has('[data-returned="preview-link"]')).toBe(false);
});

it('explains a missing delivery and gives the editor a route to prepare it without recording a delivery', async () => {
  const previewReturnedLink = vi.fn();
  await open({ inspectReturnedReview: async () => ({ ...records, deliveries: [] }), previewReturnedLink });
  await press('[data-returned="open"]');
  expect(made.text()).toContain('已有返稿，未找到本书送达记录');
  expect(made.text()).toContain('实际送达作者后');
  expect(made.has('[data-returned="drafts"]')).toBe(true);
  expect(made.has('[data-returned="confirm-link"]')).toBe(false);
  expect(made.has('[data-returned="inspect"]')).toBe(false);
  expect(previewReturnedLink).not.toHaveBeenCalled();
});

it('drops the previous controls on a wrong Book and retries only for the mounted Book', async () => {
  let result = standing;
  const inspectReturnedReview = vi.fn(async () => result);
  await open({ inspectReturnedReview });
  await press('[data-returned="open"]');
  expect(made.has('[data-returned="inspect"]')).toBe(true);
  for (result of [{ ...standing, bookId: 'other' }, { ...standing, confirmations: [{ ...saved, bookId: 'other' }] }]) {
    await press(made.has('[data-returned="retry"]') ? '[data-returned="retry"]' : '[data-returned="read"]');
    expect(made.text()).toContain('与本书不符');
    expect(made.has('[data-returned="inspect"]')).toBe(false);
    expect(made.has('[data-returned="receive"]')).toBe(false);
  }
  result = records;
  await press('[data-returned="retry"]');
  expect(inspectReturnedReview).toHaveBeenLastCalledWith({ bookId });
  expect(made.has('[data-returned="delivery"]')).toBe(true);
});

it.each(['whole', 'single'])('keeps an active %s review ahead of a pair while the return remains reachable', async kind => {
  const run = runOf({ state: 'running', ...(kind === 'single' ? { categories: runOf().categories.slice(0, 1) } : {}) });
  await open({ inspectReturnedReview: async () => standing }, 'preact', run);
  expect(made.find('[data-lead-action]').textContent).toBe('查看进度');
  await press('[data-lead-action]');
  if (kind === 'single') expect(made.host.openRun).toHaveBeenCalledExactlyOnceWith(run.reviewRunId);
  else expect(made.surface.store.get().surface).toBe('progress');
  await press('[data-returned="open"]');
  expect(made.has('[data-returned="inspect"]')).toBe(true);
});

it('offers a reply file before the first delivery and keeps cancellation separate from delivery', async () => {
  const scope = { bookId, revisionId: 'revision-1', runId: 'run-1' };
  const ref = { key: { ...scope, view: 'outline', audience: 'author' } as const, ledgerRevision: 1, version: 2 };
  const status = { revisionLabel: '初稿', current: true, ledgerRevision: 1, gaps: [], pending: [] };
  const chooseReplyOutlineExport = vi.fn(async () => ({ outcome: 'cancelled' as const }));
  const recordAuthorDelivery = vi.fn();
  await open({ inspectReturnedReview: async () => ({ ...records, deliveries: [] }), inspectDelivery: async () => status,
    readDeliveryDraft: async () => ({ ...ref, status, points: [], exports: [], canUndo: false, comparison: [] }),
    previewReplyOutline: async () => ({ ref, digest: 'preview', revisionLabel: '初稿', pending: [], changed: [], paragraphs: ['给作者的话'], comments: [{ from: 0, to: 1 }], prompt: '请回复' }),
    chooseReplyOutlineExport, recordAuthorDelivery });
  await press('[data-lead-action="prepare-delivery"]');
  for (const label of ['初审提纲', '作者', '预览可回复提纲', '另存可回复提纲…']) {
    const button = made.root.querySelectorAll('button').find(node => node.textContent === label);
    expect(button, label).toBeDefined();
    button!.click();
    await settled();
  }
  expect(chooseReplyOutlineExport).toHaveBeenCalledExactlyOnceWith({ ref, digest: 'preview' });
  expect(recordAuthorDelivery).not.toHaveBeenCalled();
  expect(made.text()).toContain('已取消另存');
});

it('takes an empty author preview back to the hidden choices without selecting, saving or sending anything', async () => {
  const status = { revisionLabel: '初稿', current: true, ledgerRevision: 1, gaps: [], pending: [] };
  const draft: DeliveryDraft = { key: { bookId, revisionId: 'revision-1', runId: 'run-1', view: 'outline', audience: 'author' },
    version: 1, ledgerRevision: 1, status, exports: [], comparison: [], canUndo: false,
    points: [{ id: 'point', selected: false, members: [], paragraphs: [{ field: 'topic', generated: '合成讨论点', handEdit: null }] }] };
  const changeDeliveryDraft = vi.fn(), chooseAuthorOutlineExport = vi.fn();
  await open({ inspectReturnedReview: async () => ({ ...records, returns: [] }), inspectDelivery: async () => status,
    readDeliveryDraft: async () => draft, changeDeliveryDraft, chooseAuthorOutlineExport,
    previewAuthorOutline: vi.fn().mockRejectedValue({ code: 'DELIVERY_EMPTY', message: '请至少选入一个有对外措辞的讨论点。' }) });
  for (const name of ['整理交付', '初审提纲', '作者', '仅看已选', '预览作者提纲', '去选问题']) {
    if (name === '预览作者提纲') expect(made.text()).toContain('作者提纲已选 0 项');
    const button = made.root.querySelectorAll('button').find(el => el.textContent === name);
    expect(button, name).toBeDefined();
    button!.click(); await settled();
  }
  expect(made.root.querySelector('textarea')!.value).toBe('合成讨论点');
  expect(changeDeliveryDraft).not.toHaveBeenCalled();
  expect(chooseAuthorOutlineExport).not.toHaveBeenCalled();
});

it('holds the Book and the newer hand edit when input arrives while saving before reply preview', async () => {
  const saving = Promise.withResolvers<DeliveryDraft>();
  const previewReplyOutline = vi.fn();
  const status = { revisionLabel: '初稿', current: true, ledgerRevision: 1, gaps: [], pending: [] };
  const draft: DeliveryDraft = { key: { bookId, revisionId: 'revision-1', runId: 'run-1', view: 'outline', audience: 'author' },
    version: 1, ledgerRevision: 1, status, exports: [], comparison: [], canUndo: false,
    points: [{ id: 'point', selected: true, members: [], paragraphs: [{ field: 'topic', generated: '初稿', handEdit: null }] }] };
  const changeDeliveryDraft = vi.fn<RendererApi['changeDeliveryDraft']>().mockImplementationOnce(() => saving.promise)
    .mockResolvedValueOnce({ ...draft, version: 3 });
  await open({ inspectReturnedReview: async () => ({ ...records, returns: [] }), inspectDelivery: async () => status,
    readDeliveryDraft: async () => draft, changeDeliveryDraft, previewReplyOutline, chooseReplyOutlineExport: vi.fn() });
  for (const name of ['整理交付', '初审提纲', '作者']) {
    made.root.querySelectorAll('button').find(el => el.textContent === name)!.click();
    await settled();
  }
  const text = made.root.querySelector('textarea')!;
  text.value = '第一笔';
  text.dispatchEvent({ type: 'input' });
  made.root.querySelectorAll('button').find(el => el.textContent === '预览可回复提纲')!.click();
  expect(await made.surface.settle()).toBe(false);
  text.value = '后来的字';
  text.dispatchEvent({ type: 'input' });
  saving.resolve({ ...draft, version: 2 });
  await settled();
  expect(previewReplyOutline).not.toHaveBeenCalled();
  expect(made.root.querySelector('textarea')!.value).toBe('后来的字');
  expect(await made.surface.settle()).toBe(true);
  expect(changeDeliveryDraft.mock.calls[1]![0]).toMatchObject({ ref: { version: 2 }, change: { text: '后来的字' } });
});

it('keeps a questionable or withdrawn confirmation visible without offering any reliance on it', async () => {
  const inspectContinuation = vi.fn();
  await open({ inspectReturnedReview: async () => ({ ...records, confirmations: [
    { ...saved, state: 'doubtful', problem: { code: 'changed', detail: '稿次不符。', recovery: '选择新稿。' } },
    { ...saved, confirmationId: 'past', state: 'withdrawn', withdrawn: { at: '2026-11-10', reason: '选错文件' } },
  ] }), inspectContinuation });
  await press('[data-returned="open"]');
  await press('[data-returned="history"]');
  expect(made.text()).toContain('稿次不符。选择新稿。');
  expect(made.has('[data-returned="inspect"]')).toBe(false);
  made.root.querySelectorAll('[data-returned="history"]')[1]!.click();
  await settled();
  expect(made.text()).toContain('选错文件');
  expect(made.has('[data-returned="withdraw"]')).toBe(false);
  expect(made.has('[data-returned="receive"]')).toBe(false);
  expect(inspectContinuation).not.toHaveBeenCalled();
  await press('[data-returned="pair"]');
  expect(made.has('[data-returned="delivery"]')).toBe(true);
  expect(made.has('[data-returned="confirm-link"]')).toBe(false);
});

it('keeps the input method in charge of Escape and holds the Book until the picker settles', async () => {
  const picked = Promise.withResolvers<{ outcome: 'cancelled' }>();
  const chooseReturnedOutline = vi.fn(() => picked.promise);
  await open({ inspectReturnedReview: async () => standing, chooseReturnedOutline });
  await press('[data-lead-action]');
  const reason = made.find('[data-returned-field]');
  (reason as unknown as MiniElement).dispatchEvent({ type: 'compositionstart', bubbles: true });
  keyboard(reason, 'Escape', { isComposing: true });
  expect(made.surface.panel.hidden).toBe(false);
  expect(await made.surface.settle()).toBe(false);
  (reason as unknown as MiniElement).dispatchEvent({ type: 'compositionend', bubbles: true });
  const receive = made.find('[data-returned="receive"]');
  receive.click(); receive.click();
  expect(chooseReturnedOutline).toHaveBeenCalledExactlyOnceWith({ bookId, exportId: key.exportId });
  expect(await made.surface.settle()).toBe(false);
  picked.resolve({ outcome: 'cancelled' });
  await settled();
  expect(made.text()).toContain('已取消取回');
  expect(await made.surface.settle()).toBe(true);
  keyboard(made.find('[data-returned="receive"]'), 'Escape');
  expect(made.surface.panel.hidden).toBe(true);
});

it('does not put a late answer into the next Book or fetch replies there', async () => {
  const pending = Promise.withResolvers<ReturnedReviewView>();
  const inspectReturnedReview = vi.fn(async () => standing).mockImplementationOnce(async () => standing).mockImplementationOnce(() => pending.promise);
  await open({ inspectReturnedReview });
  await press('[data-lead-action]');
  const previous = made.surface;
  previous.destroy();
  await open({ inspectReturnedReview: async () => ({ ...records, returns: [] }) });
  pending.resolve(standing);
  await settled();
  expect(previous.panel.textContent).not.toContain('作者回复与协商');
  expect(made.find('[data-lead-action]').textContent).toBe('整理交付');
});

const initial: ContinuationInspection = {
  delivered: { ...key, revisionLabel: '上稿', deliveredAt: '2026-10-01', deliveredLedgerRevision: 2, ledger: { reviewRunId: 'first', ledgerId: 'old', revision: 3 } },
  returned: { ...key, revisionLabel: '新稿', importedAt: '2026-10-02', ledger: null },
  affected: { before: [1], after: [2] }, decisions: [], coverage: null, next: '请查看补检计划。',
};

it('uses the selected import at confirmation and the newest saved revision only after the editor confirms it', async () => {
  const imported = { ...key, revisionId: 'imported' };
  const inspectContinuation = vi.fn(async () => initial);
  const confirmReturnedLink = vi.fn(async () => standing);
  const previewReturnedLink = vi.fn(async () => ({ key: imported, standing: null, problems: [], doubts: [] }));
  await open({ inspectReturnedReview: async () => ({ ...records, returns: [{ ...records.returns[0]!, revisionId: imported.revisionId }] }),
    previewReturnedLink, confirmReturnedLink, inspectContinuation });
  expect(made.find('[data-lead-action]').textContent).toBe('整理交付');
  await press('[data-returned="open"]');
  for (const name of ['delivery', 'return', 'preview-link', 'confirm-link', 'inspect']) await press('[data-returned="' + name + '"]');
  expect(previewReturnedLink).toHaveBeenCalledExactlyOnceWith(imported);
  expect(confirmReturnedLink).toHaveBeenCalledExactlyOnceWith({ ...imported, doubts: [], clientCommandId: expect.any(String) });
  expect(inspectContinuation).toHaveBeenCalledExactlyOnceWith(key);
});

it.each([false, true])('keeps comparison and the new outline on unproven origin without a recheck or a carry (import verified: %s)', async verified => {
  const ledger = { reviewRunId: 'second', revision: 2, ledgerId: 'new' };
  const round = { ...ledger, revisionId: key.revisionId, revisionLabel: '新稿' };
  const inspectContinuation = vi.fn().mockRejectedValue({ code: 'RETURNED_UNPROVEN', message: '来源不确定' });
  const readReturnedPremises = vi.fn(async () => ({ key: { ...ledgerOf([]).key, ledgerId: 'old' }, revision: 3,
    targetRevisionId: key.revisionId, items: [], affected: [], unrecorded: [] }));
  await open({ inspectReturnedReview: async () => ({ ...verified ? standing : records, confirmations: [{ ...saved, reviews: [round] }] }),
    inspectContinuation, readReturnedPremises, compareReturned: async () => ({ status: 'compared', bookId, manuscriptId: 'manuscript-a',
      branchId: 'branch-a', items: [], delivered: initial.delivered, returned: { ...initial.returned, ledger },
      trace: { state: 'unproven', gaps: [{ code: 'lineage-unconfirmed', detail: '来源不确定' }] } }) });
  expect(made.find('[data-lead-action]').textContent).toBe('整理交付');
  await press('[data-returned="open"]');
  await press('[data-returned="review"]');
  expect(made.host.openRun).toHaveBeenCalledExactlyOnceWith('second');
  expect(made.host.started).not.toHaveBeenCalled();
  await press('[data-returned="inspect"]');
  expect(inspectContinuation).toHaveBeenCalledTimes(verified ? 1 : 0);
  expect(readReturnedPremises).toHaveBeenCalledExactlyOnceWith({ bookId, ledgerId: 'old', revision: 3, targetRevisionId: key.revisionId });
  expect(made.has('[data-returned="plan"]')).toBe(false);
  expect(made.has('[data-returned="carry"]')).toBe(false);
  expect(made.has('[data-returned="outline"]')).toBe(true);
});

it('keeps a changed premise, an unrecorded one and a gap apart even when the local words match', async () => {
  const ledger = { reviewRunId: 'second', revision: 2, ledgerId: 'new' };
  const subject = { kind: 'judgment' as const, id: 'old' };
  const previous = { subject, checkId: 'read-through', checkLabel: '通读', output: 'judgment' as const, rule: null, replacement: null,
    held: false, statement: '原来只有一把钥匙', choice: 'accept' as const, note: null, decidedInRevision: 1, decidedAfterDelivery: false };
  const identity = { old: previous, places: [], words: 'same', context: 'same', decisionType: 'same', matched: previous,
    rivals: [], state: 'local-match', reasons: [] } as const;
  const basis = { subject, decision: null, judgment: null, primary: [], evidence: [], sources: [], changeId: null };
  const review = { identity, state: 'review', reason: '需复核', next: '核对依据', locks: [] } as const;
  const inspectContinuation = vi.fn(async (): Promise<ContinuationInspection> => ({
    ...initial, returned: { ...initial.returned, ledger },
    decisions: [{ ...review, premises: { ...basis, state: 'unrecorded', changes: [] } },
      { ...review, premises: { ...basis, state: 'review', changes: [{ cause: 'paragraph-changed', detail: '原处已改。', recovery: '查看新稿。',
        after: { blockId: 'later', position: 17, digest: 'new' } }] } }],
    coverage: { complete: false, deliverable: false, gaps: [{ checkId: 'scan', checkLabel: '核查', startPosition: 1, endPosition: 3,
      chapterTitles: ['第一章'], state: 'unfinished', reason: '尚未读完', resume: 'supplement-run', resumeLabel: '补读' }] },
  }));
  await open({ inspectReturnedReview: async () => ({ ...standing, confirmations: [{ ...saved, reviews: [
    { ...ledger, revisionId: key.revisionId, revisionLabel: '新稿' }, { ...ledger, reviewRunId: 'older', revisionId: 'previous', revisionLabel: '其他稿' }] }] }), inspectContinuation });
  await press('[data-returned="open"]');
  await press('[data-returned="inspect"]');
  expect(inspectContinuation).toHaveBeenCalledExactlyOnceWith({ ...key, reviewRunId: 'second' });
  expect(made.text()).toContain('未记录依据');
  expect(made.text()).toContain('依据变化，请复核');
  expect(made.text()).toContain('尚未读完');
  expect(made.has('[data-returned="carry"]')).toBe(false);
  expect(made.has('[data-returned="outline"]')).toBe(false);
  await press('[data-returned="locate"]');
  expect(made.host.jump).toHaveBeenCalledExactlyOnceWith('later');
});

it('uses only the latest confirmed revision, never launches without a receipt, then starts once on a new plan', async () => {
  const inspectContinuation = vi.fn(async () => initial);
  const plan = { scope: '本书全稿', units: 2, steps: ['补查'], reference: [], send: '合成接收方', usage: '两章', adaptations: [], startReceipt: 'receipt' };
  const checks = [{ checkId: 'scan', label: '逐章', reason: '重查改动', recomputed: [2], reused: [{ unitOrdinal: 1, revisionId: 'old', sourceUnitOrdinal: 1 }] }];
  const previewContinuation = vi.fn(async () => ({ plan, checks })).mockResolvedValueOnce({ plan: { ...plan, startReceipt: '' }, checks });
  const launchContinuation = vi.fn(async () => workspaceOf({ run: runOf({ reviewRunId: 'new' }) }));
  await open({ inspectReturnedReview: async () => standing, inspectContinuation, previewContinuation, launchContinuation });
  await press('[data-lead-action]');
  await press('[data-returned="inspect"]');
  expect(inspectContinuation).toHaveBeenCalledExactlyOnceWith(key);
  expect(made.has('[data-returned="outline"]')).toBe(false);
  await press('[data-returned="plan"]');
  expect(made.has('[data-returned="launch"]')).toBe(false);
  await press('[data-returned="plan"]');
  expect(made.text()).toContain('合成接收方');
  expect(made.text()).toContain('复用部分');
  expect(launchContinuation).not.toHaveBeenCalled();
  const launch = made.find('[data-returned="launch"]');
  launch.click(); launch.click();
  await settled();
  expect(launchContinuation).toHaveBeenCalledExactlyOnceWith({ ...key, executionConfig: {}, rememberedChoice: false,
    localCheck: {}, previewed: 'receipt', clientCommandId: expect.any(String) });
  expect(made.host.started).toHaveBeenCalledExactlyOnceWith('new');
});

it('takes only a review of the latest revision as this round and stops when the service answers from one the records do not list', async () => {
  const earlier = { reviewRunId: 'second', ledgerId: 'new', revisionId: 'previous', revisionLabel: '其他稿' };
  const later = { reviewRunId: 'third', ledgerId: 'newest', revisionId: key.revisionId, revisionLabel: '新稿' };
  const answer = (reviewRunId: string, ledgerId: string): ContinuationInspection =>
    ({ ...initial, returned: { ...initial.returned, ledger: { reviewRunId, ledgerId, revision: 1 } } });
  let reviews = [earlier];
  const inspectContinuation = vi.fn(async () => initial).mockImplementationOnce(async () => answer('second', 'new'));
  await open({ inspectReturnedReview: async () => ({ ...standing, confirmations: [{ ...saved, reviews }] }), inspectContinuation });
  await press('[data-lead-action]');
  await press('[data-returned="inspect"]');
  expect(made.text()).toContain('这轮审阅已有变化');
  expect(made.has('[data-returned="plan"]')).toBe(false);
  await press('[data-returned="retry"]');
  await press('[data-returned="inspect"]');
  expect(inspectContinuation.mock.calls).toEqual([[key], [key]]);
  expect(made.has('[data-returned="plan"]')).toBe(true);
  expect(made.has('[data-returned="outline"]')).toBe(false);

  reviews = [later, { ...later, reviewRunId: 'same-text-before', ledgerId: 'replaced' }, earlier];
  inspectContinuation.mockImplementation(async () => answer('third', 'newest'));
  await press('[data-returned="read"]');
  await press('[data-returned="inspect"]');
  expect(inspectContinuation).toHaveBeenLastCalledWith({ ...key, reviewRunId: 'third' });
  expect(made.has('[data-returned="plan"]')).toBe(true);
});

it.each(['SERVICE_TIMEOUT', 'SERVICE_RESPONSE_INVALID'])('retires the return preview when the launch outcome is unknown (%s)', async code => {
  const launchContinuation = vi.fn().mockRejectedValue({ code, message: 'C:/synthetic/detail' });
  const confirmed = { ...standing, returns: records.returns.map(row => ({ ...row, lineageConfirmed: true })) };
  await open({ inspectReturnedReview: async () => confirmed, inspectContinuation: async () => initial, launchContinuation,
    previewContinuation: async () => ({ plan: { scope: '本书全稿', units: 1, steps: [], reference: [], send: '合成接收方', usage: '一章',
      adaptations: [], startReceipt: 'checked' }, checks: [{ checkId: 'scan', label: '扫描', reason: '需重查', recomputed: [1], reused: [] }] }) });
  await press('[data-lead-action]');
  await press('[data-returned="inspect"]');
  await press('[data-returned="plan"]');
  await press('[data-returned="launch"]');
  expect(made.text()).toContain('先查看审阅任务');
  expect(made.text()).not.toContain('synthetic');
  expect(made.has('[data-returned="launch"]')).toBe(false);
  expect(made.has('[data-returned="plan"]')).toBe(false);
  await press('[data-returned="retry"]');
  expect(launchContinuation).toHaveBeenCalledOnce();
  expect(made.host.started).not.toHaveBeenCalled();
});

it('retires a refused launch receipt before allowing a new attempt', async () => {
  const launchContinuation = vi.fn().mockRejectedValueOnce({ code: 'REVIEW_PREVIEW_CHANGED', message: '接收方有变化，请重新看计划。' })
    .mockResolvedValueOnce(workspaceOf({ run: runOf({ reviewRunId: 'retry' }) }));
  let generation = 0;
  await open({ inspectReturnedReview: async () => standing, inspectContinuation: async () => initial, launchContinuation,
    previewContinuation: async () => ({ plan: { scope: '本书全稿', units: 1, steps: [], reference: [], send: '合成接收方', usage: '一章',
      adaptations: [], startReceipt: 'plan-' + ++generation }, checks: [{ checkId: 'scan', label: '扫描', reason: '需重查', recomputed: [1], reused: [] }] }) });
  await press('[data-lead-action]');
  await press('[data-returned="inspect"]');
  await press('[data-returned="plan"]');
  await press('[data-returned="launch"]');
  expect(made.has('[data-returned="launch"]')).toBe(false);
  expect(made.host.started).not.toHaveBeenCalled();
  await press('[data-returned="plan"]');
  await press('[data-returned="launch"]');
  expect(launchContinuation.mock.calls.map(([request]) => request.previewed)).toEqual(['plan-1', 'plan-2']);
  expect(made.host.started).toHaveBeenCalledExactlyOnceWith('retry');
});
