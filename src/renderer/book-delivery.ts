import type { RendererApi } from '../shared/protocol.js';
import type { DeliveryDraftApi } from '../shared/protocol/delivery-drafts.js';
import { mountDeliveryDrafts } from './delivery-drafts.js';
import { rendererErrorMessage } from './error-words.js';

/** 交付物 can be opened directly, with no manuscript screen or previous run in memory. */
export function mountBookDelivery(root: HTMLElement, bookId: string,
  api: Pick<RendererApi, 'getBookOverview' | 'inspectReviewLedger'> & DeliveryDraftApi) {
  let drafts: ReturnType<typeof mountDeliveryDrafts> | undefined;
  let destroyed = false;

  async function load() {
    if (destroyed) return;
    root.hidden = true;
    root.replaceChildren();
    try {
      const { book, manuscriptAnchor: anchor } = await api.getBookOverview({ bookId, historyCursor: null });
      if (destroyed || !anchor || book.bookId !== bookId) return;
      const result = await api.inspectReviewLedger({ bookId, reviewRunId: null, revision: null });
      if (destroyed || !result) return;
      const { ledger } = result;
      const { key } = ledger;
      if (key.bookId !== bookId || key.manuscriptId !== anchor.manuscriptId || key.branchId !== anchor.branchId ||
          ledger.freshness.state !== 'current' || ledger.revision === 0 || ledger.revision !== ledger.latestRevision ||
          !ledger.delivery.deliverable) return;
      const scope = { bookId, revisionId: key.manuscriptRevisionId, runId: key.primaryReviewRunId };
      root.hidden = false;
      drafts = mountDeliveryDrafts({ root, scope, api, errorMessage: rendererErrorMessage });
      await drafts.ready;
    } catch (error) {
      if (destroyed) return;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn quiet';
      retry.textContent = '重新读取';
      retry.addEventListener('click', () => void load(), { once: true });
      root.hidden = false;
      root.replaceChildren(rendererErrorMessage(error, '暂时无法读取本书的审阅记录。'), retry);
    }
  }

  return {
    ready: load(),
    flush: () => drafts?.flush() ?? Promise.resolve(true),
    destroy() { destroyed = true; drafts?.destroy(); },
  };
}
