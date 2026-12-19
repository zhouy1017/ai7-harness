import type { GlobalAttentionItemProjection } from '../protocol.js';

/** A failed read grants no execution rights. Only the Book's independently verified report can be opened. */
export type HistoryReason = 'profile' | 'behavior' | 'contract' | 'incomplete' | 'binding' | 'unconfirmed' | 'record' | 'report';

export interface HistoricalReviewIssue {
  readonly reviewRunId: string;
  readonly ordinal: number;
  readonly reason: HistoryReason;
  readonly reportAvailable: boolean;
}

export type TaskAttentionItem = GlobalAttentionItemProjection & { readonly historyIssue?: HistoricalReviewIssue };
