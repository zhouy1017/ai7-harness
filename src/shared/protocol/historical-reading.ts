import type { GlobalAttentionItemProjection } from '../protocol.js';

/** A failed read grants no execution rights. Only the Book's independently verified report can be opened. */
export type HistoryReason = 'profile' | 'behavior' | 'contract' | 'incomplete' | 'binding' | 'unconfirmed' | 'record' | 'report';

export function historyReasonForCode(code: string): HistoryReason | null {
  switch (code) {
    case 'ANALYSIS_CHILD_PROFILE_REFUSED': return 'profile';
    case 'ANALYSIS_HISTORY_BEHAVIOR_INVALID': return 'behavior';
    case 'ANALYSIS_HISTORY_CONTRACT_UNKNOWN': return 'contract';
    case 'ANALYSIS_HISTORY_INCOMPLETE': return 'incomplete';
    case 'ANALYSIS_HISTORY_BINDING_INVALID': return 'binding';
    case 'ANALYSIS_HISTORY_NOT_SETTLED':
    case 'REVIEW_OUTCOME_UNCONFIRMED':
    case 'ANALYSIS_RESUME_OUTCOME_UNKNOWN':
    case 'EXECUTION_OUTCOME_UNKNOWN': return 'unconfirmed';
    case 'REVIEW_HISTORY_REPORT_INVALID': return 'report';
    case 'REVIEW_RECORD_INVALID':
    case 'ANALYSIS_RECORD_INVALID':
    case 'ANALYSIS_CANONICAL_INVALID': return 'record';
    default: return null;
  }
}

export interface HistoricalReviewIssue {
  readonly reviewRunId: string;
  readonly ordinal: number;
  readonly reason: HistoryReason;
  readonly reportAvailable: boolean;
}

export type TaskAttentionItem = GlobalAttentionItemProjection & { readonly historyIssue?: HistoricalReviewIssue };
