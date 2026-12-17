import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { mountBookDelivery } from '../../src/renderer/book-delivery.js';
import { manuscriptWorkbench } from '../../src/renderer/manuscript-workbench.js';
import { workbenchCommands } from '../../src/renderer/workbench/adapters.js';
import { isFullReview } from '../../src/renderer/workbench/facts.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { EditorialStore } from '../../src/service/store.js';
import type { RendererApi } from '../../src/shared/protocol.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { installMiniDom } from '../support/mini-dom.js';
import { launchComprehensive } from '../support/comprehensive-review.js';
import { LedgerSession, LOCAL_CHECK } from '../support/review-ledger.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

const seeded = sample1Seed({ title: '审阅与交付' });

function deliveryApi(store: EditorialStore) {
  const api = {
    getBookOverview: async ({ bookId }) => store.getBookOverview(bookId),
    inspectReviewLedger: input => store.wholeReview('inspectReviewLedger', input, false),
    inspectDelivery: input => store.wholeReview('inspectDelivery', input, false),
  } satisfies Partial<RendererApi>;
  return { api: api as RendererApi, inspectDelivery: vi.spyOn(api, 'inspectDelivery') };
}

it('uses the book brief and review offer, then keeps a local check read-only without opening a ledger', async () => {
  const roots = await createSeededServiceTestRoots();
  const restore = installMiniDom();
  let session: LedgerSession | undefined;
  try {
    const { book: { bookId, revisionId }, place } = await seeded();
    place(roots.dataRoot);
    session = await LedgerSession.open(roots, 'sample1-review-cross-chapter-authored');
    const { store } = session;
    const commands = workbenchCommands({
      inspectReviewWorkspace: async input => store.inspectReviewWorkspace(bookId, input?.reviewRunId ?? null),
      inspectBookBrief: async input => store.inspectBookBrief(input),
      updateBookBrief: async input => store.updateBookBrief(input),
      offerComprehensiveReview: input => store.wholeReview('offerComprehensiveReview', input, false),
      inspectReviewLedger: input => store.wholeReview('inspectReviewLedger', input, false),
      syncReviewLedger: input => store.wholeReview('syncReviewLedger', input, false),
      decideReviewLedger: input => store.wholeReview('decideReviewLedger', input, false),
      previewTaskLaunch: vi.fn(), launchReviewRun: vi.fn(), continueReviewRun: vi.fn(),
    }, bookId);
    const workspace = await commands.readReview(null);
    const asked = await commands.readPlan(workspace, null);
    if (asked.state !== 'needs-confirmation') throw new Error(asked.state);
    expect(await commands.readPlan(workspace, 'f'.repeat(64))).toEqual(asked);
    expect(await commands.readPlan(workspace, asked.manuscript)).toMatchObject({ state: 'ready', readThrough: true, confirmedWithoutChapters: asked.manuscript });
    const brief = commands.brief!;
    const original = await brief.read();
    await brief.save({ ...original.fields, genre: '散文' }, original.version);
    await expect(brief.save(original.fields, original.version)).rejects.toMatchObject({ code: 'BOOK_BRIEF_CHANGED' });
    const latest = await brief.read();
    expect(latest.fields.genre).toBe('散文');
    expect((await brief.save({ ...latest.fields, stage: 'proof' }, latest.version)).fields.stage).toBe('proof');

    const reviewRunId = await session.reviewLocally(bookId);
    expect(isFullReview((await commands.readReview(reviewRunId)).run!)).toBe(false);
    const ledger = await commands.ledger!.read({ revisionId, reviewRunId });
    expect(ledger?.key).toMatchObject({ bookId, manuscriptRevisionId: revisionId, primaryReviewRunId: reviewRunId });
    expect(ledger?.revision).toBe(0);
    expect(ledger?.delivery.deliverable).toBe(false);
    const { api, inspectDelivery } = deliveryApi(store);
    const root = document.createElement('section');
    const page = mountBookDelivery(root, bookId, api);
    await page.ready;
    expect(root.hidden).toBe(true);
    expect(root.textContent).not.toContain('整理交付');
    expect(inspectDelivery).not.toHaveBeenCalled();
    page.destroy();

    const attempt = document.createElement('section');
    const scope = { bookId, revisionId, runId: reviewRunId };
    const manual = manuscriptWorkbench(api).mountDelivery(attempt, scope, undefined);
    expect(await manual.ready).toBe(false);
    await expect(inspectDelivery.mock.results[0]!.value).rejects.toMatchObject({ code: 'DELIVERY_LEDGER_MISSING' });
    expect(attempt.textContent).toContain('请先打开这次全面审阅的底账');
    expect(attempt.textContent).not.toMatch(/初审提纲|逐章精编|终校核红/u);
    expect(await manual.flush()).toBe(true);
    manual.destroy();
    await expect(store.wholeReview('readDeliveryDraft', { ...scope, view: 'outline', audience: 'author' }, false))
      .rejects.toMatchObject({ code: 'DELIVERY_LEDGER_MISSING' });
    expect(await api.inspectReviewLedger({ bookId, reviewRunId: null, revision: null })).toBeNull();
  } finally {
    restore();
    await session?.close();
    await roots.dispose();
  }
});

it('shows gaps only for a persisted unfinished whole review and refuses another revision', async () => {
  const roots = await createSeededServiceTestRoots();
  const restore = installMiniDom();
  const governor = new ModelRequestGovernor();
  let store: EditorialStore | undefined;
  let capture: ReturnType<typeof capturedOrdinaryExecution> | undefined;
  try {
    const { book: { bookId }, place } = await seeded();
    place(roots.dataRoot);
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    // Authorize the offered procedure in the disposable store. No driver runs any check.
    capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, () => undefined);
    store.saveSearchBackendCredential('search-tinyfish', null, 'ready');
    store.selectSearchBackend('search-tinyfish');
    const run = await launchComprehensive(store, capture.policy, bookId, LOCAL_CHECK);
    expect(isFullReview(run)).toBe(true);
    await store.wholeReview('syncReviewLedger', { bookId, reviewRunId: run.reviewRunId }, false);
    const { api, inspectDelivery } = deliveryApi(store);
    const latest = await api.inspectReviewLedger({ bookId, reviewRunId: null, revision: null });
    expect(latest?.ledger.revision).toBeGreaterThan(0);
    expect(latest?.ledger).toMatchObject({ key: { primaryReviewRunId: run.reviewRunId }, complete: false, delivery: { deliverable: false } });
    const root = document.createElement('section');
    const delivery = manuscriptWorkbench(api);
    const scope = { bookId, revisionId: run.manuscript.revisionId, runId: run.reviewRunId };
    const wrong = delivery.mountDelivery(root, { ...scope, revisionId: randomUUID() }, undefined);
    expect(await wrong.ready).toBe(false);
    await expect(inspectDelivery.mock.results[0]!.value).rejects.toMatchObject({ code: 'DELIVERY_NOT_ALLOWED' });
    expect(root.textContent).toContain('权限不足');
    expect(await wrong.flush()).toBe(true);
    wrong.destroy();
    const current = delivery.mountDelivery(root, scope, undefined);
    expect(await current.ready).toBe(true);
    expect(root.textContent).toContain('需补查');
    expect(root.textContent).not.toMatch(/初审提纲|逐章精编|终校核红/u);
    expect(await current.flush()).toBe(true);
    current.destroy();
    await expect(store.wholeReview('readDeliveryDraft', { ...scope, view: 'outline', audience: 'author' }, false))
      .rejects.toMatchObject({ code: 'DELIVERY_GAPS' });
    expect(capture.requests).toHaveLength(0);
  } finally {
    restore();
    await capture?.owner.dispose();
    governor.close();
    await governor.whenIdle();
    store?.close();
    await roots.dispose();
  }
});
