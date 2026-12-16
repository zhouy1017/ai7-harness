import { randomUUID } from 'node:crypto';
import type { EditorialStore } from '../../src/service/store.js';
import type { LaunchPolicyProjection, ServiceOperationMap } from '../../src/shared/protocol.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import type { ComprehensiveReviewStart } from '../../src/shared/protocol/whole-review.js';

type LaunchInput = ServiceOperationMap['launchReviewRun']['input'];

/** What the workbench is offered for this Book, with an editor's 确认没有章名 where the service asks for one. */
export async function comprehensiveOffer(store: EditorialStore, bookId: string, localCheck: LocalCheckOptions): Promise<ComprehensiveReviewStart> {
  const ask = (confirmedWithoutChapters: string | null) => store.wholeReview('offerComprehensiveReview', { bookId, localCheck, confirmedWithoutChapters }, false);
  const first = await ask(null), offer = first.state === 'needs-confirmation' ? await ask(first.manuscript) : first;
  if (offer.state !== 'ready') throw new Error(`${offer.state}: ${offer.issues.map((issue) => issue.detail).join('')}`);
  return offer.launch;
}

/** 全面审阅 as the workbench asks for it: its plan is read, and the start names that plan's recipients. Nothing is recorded yet. */
export function previewed(store: EditorialStore, policy: LaunchPolicyProjection, bookId: string, start: ComprehensiveReviewStart, more: Partial<LaunchInput> = {}): LaunchInput {
  const input = { ...start, categoryIds: [...start.categoryIds], ...more, clientCommandId: more.clientCommandId ?? randomUUID() };
  const { startReceipt } = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input } }, policy);
  if (startReceipt === undefined) throw new Error('the preview of a review names its recipients');
  return { ...input, bookId, previewed: startReceipt };
}

/** Offer, plan and start in one step, for a test of what comes after the start. */
export async function launchComprehensive(store: EditorialStore, policy: LaunchPolicyProjection, bookId: string, localCheck: LocalCheckOptions, more: Partial<LaunchInput> = {}) {
  return store.launchReviewRun(previewed(store, policy, bookId, await comprehensiveOffer(store, bookId, localCheck), more), policy).projection.run!;
}
