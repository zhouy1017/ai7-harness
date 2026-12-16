import type { ReviewLedgerDecision, ReviewLedgerJudgment, ReviewLedgerKey, ReviewLedgerSourceRef, ReviewLedgerSubject } from './review-ledger.js';

/** Compare a frozen ledger with a saved manuscript revision, or with the working text of its own branch. */
export interface ReturnedPremisesRequest {
  readonly bookId: string;
  readonly ledgerId: string;
  readonly revision?: number;
  readonly targetRevisionId?: string;
}

export interface PremiseParagraph {
  readonly blockId: string;
  readonly position: number;
  readonly digest: string;
}

export interface PremisePassage extends PremiseParagraph {
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  readonly text: string;
}

export interface ReturnedEvidence extends PremisePassage {
  readonly role: 'premise' | 'counterexample' | 'checked-block';
  readonly origin: 'window' | 'read-back' | 'finding';
}

export interface PremiseChange {
  readonly cause: 'paragraph-deleted' | 'passage-removed' | 'paragraph-changed' | 'ambiguous' | 'neighbour-changed' |
    'source-withdrawn' | 'content-changed' | 'scope-unknown' | 'judgment-revised' | 'unrecorded';
  readonly detail: string;
  readonly recovery: string;
  /** A neighbour change names the premise it touches and the two neighbouring paragraphs. */
  readonly anchor?: ReturnedEvidence;
  readonly before?: PremiseParagraph | null;
  /** A paragraph without a range is a place to check, never a verified new quotation. */
  readonly after?: PremiseParagraph | PremisePassage | null;
  readonly source?: ReviewLedgerSourceRef;
}

export interface ReturnedPremiseItem {
  readonly subject: ReviewLedgerSubject;
  readonly decision: ReviewLedgerDecision | null;
  /** The judgement behind this item at decision time, including a card the read-through produced for it. */
  readonly judgment: Pick<ReviewLedgerJudgment, 'judgmentId' | 'standing'> | null;
  readonly primary: readonly PremisePassage[];
  readonly evidence: readonly ReturnedEvidence[];
  readonly sources: readonly ReviewLedgerSourceRef[];
  /** Only the recorded dependencies are tested. Even unchanged still requires the delivery, local and agreement checks. */
  readonly state: 'unchanged' | 'review' | 'unrecorded';
  readonly changes: readonly PremiseChange[];
  /** Stable across reads and unrelated edits. There is no change to notify for missing evidence alone. */
  readonly changeId: string | null;
}

export interface ReturnedPremises {
  readonly key: ReviewLedgerKey;
  readonly revision: number;
  readonly targetRevisionId: string | null;
  readonly items: readonly ReturnedPremiseItem[];
  /** Known changes or an unverifiable dependency. Missing records are separate and never clear an item. */
  readonly affected: readonly ReviewLedgerSubject[];
  readonly unrecorded: readonly ReviewLedgerSubject[];
}
