import type { ReviewLedgerDecisionChoice, ReviewLedgerSubject } from './review-ledger.js';

/**
 * 跨稿同一处决定 (Issue #1903; ADR 0113 §5, editor-surfaces §13.6): one decision of the ledger a delivery was made from, looked for in
 * the manuscript that came back. Three judgements are made apart and shown apart: the words, their context, and the kind of decision.
 * Each side is read from its own saved revision and its own ledger. An equal ID, paragraph number, digest or text proves nothing here.
 *
 * `local-match` says only that the place and the question are the same. It is not 「沿用上轮」: {@link RETURNED_IDENTITY_OWED} is still the
 * consumer's to establish, and the old ledger, the old decision and the manuscript are never written.
 *
 * Import this file directly; `protocol.ts` does not re-export it until the IPC slice does.
 */
export interface ReturnedIdentityInput {
  readonly bookId: string;
  /** The exported author file the editor recorded as delivered (`OutlineReceipt.exportId`). It fixes the old revision, review and ledger. */
  readonly exportId: string;
  /** The returned manuscript: what its reimport produced, or a later revision made from that. */
  readonly revisionId: string;
  /** The reimport that brought the manuscript back (`reimportRecordId`). `null` compares the texts and matches nothing. */
  readonly reimportRecordId: string | null;
  /** The new review to compare with; without it the newest later ledger of `revisionId`, if there is one. */
  readonly reviewRunId?: string;
  /** Old ledger items to look for; without it every item with a standing decision. */
  readonly subjects?: ReadonlyArray<ReviewLedgerSubject>;
}

/** This Book's recorded deliveries and reimports, for the editor to say which answers which. Being listed proves no relation. */
export interface ReturnedIdentitySources {
  readonly deliveries: ReadonlyArray<{ readonly exportId: string; readonly fileName: string; readonly deliveredAt: string; readonly revisionId: string; readonly revisionLabel: string; readonly reviewRunId: string }>;
  readonly returns: ReadonlyArray<{ readonly reimportRecordId: string; readonly fileName: string; readonly importedAt: string; readonly revisionId: string; readonly revisionLabel: string; readonly lineageConfirmed: boolean }>;
}

/** What a `local-match` leaves open. Nothing in this module answers for any of them. */
export const RETURNED_IDENTITY_OWED = [
  { key: 'delivery-reply', label: '这份返稿确实是对这次送达的答复：重新导入的记录不含送达编号，须有文件或编辑的确认' },
  { key: 'premises', label: '判断所依据的其他位置没有变化' },
  { key: 'versions', label: '两次审阅的检查与规则版本相容' },
  { key: 'permission', label: '现在仍有权沿用，所用来源没有撤回' },
] as const;

/** `unverified`: there is nothing to judge with. `ambiguous`: more than one answer fits, and none is chosen. */
export type ReturnedVerdict = 'same' | 'changed' | 'ambiguous' | 'unverified';

export interface ReturnedPlace {
  readonly blockId: string;
  readonly position: number;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  /** The words as this revision holds them. */
  readonly text: string;
  /** The nearest title or heading above; `null` without one. */
  readonly chapterTitle: string | null;
}

/** Another place of the returned manuscript with the same words, and what of its surroundings is the same. */
export interface ReturnedCandidatePlace extends ReturnedPlace {
  /** The whole paragraph is unchanged and the words stand at the same point of it. */
  readonly sameParagraph: boolean;
  readonly sameBefore: boolean;
  readonly sameAfter: boolean;
}

export type ReturnedReasonCode =
  | 'return-unproven'
  | 'old-place-unverified' | 'words-missing'
  | 'old-place-repeated' | 'place-repeated' | 'context-changed'
  | 'not-decided' | 'decision-outdated' | 'old-item-withdrawn' | 'old-item-repeated'
  | 'new-review-missing' | 'new-check-unfinished' | 'not-reported'
  | 'type-changed' | 'question-unclear' | 'new-item-repeated' | 'new-decision-differs';

export interface ReturnedReason {
  readonly code: ReturnedReasonCode;
  readonly detail: string;
  /** What lets the item be settled. */
  readonly recovery: string;
}

/** One primary place of the item. A judgement may have several; each has to be found again. */
export interface ReturnedPlaceComparison {
  /** `null` when the old ledger knew no exact place. */
  readonly old: ReturnedPlace | null;
  /** The one place with the same words and context; `null` unless both are `same`. */
  readonly found: ReturnedPlace | null;
  readonly words: ReturnedVerdict;
  readonly context: ReturnedVerdict;
  /** Where the words stand when no place is settled, the closest surroundings first, and how many there are in all. */
  readonly candidates: ReadonlyArray<ReturnedCandidatePlace>;
  readonly candidateCount: number;
  /** Where the import put the old paragraph's identity now: a lead to open, never a proof. */
  readonly sameBlock: { readonly blockId: string; readonly position: number } | null;
}

/** What was asked about the place, from the item's own ledger. Clauses are compared by their frozen text: their numbers repeat. */
export interface ReturnedQuestion {
  readonly subject: ReviewLedgerSubject;
  /** The check, or the producer of a judgement. */
  readonly checkId: string;
  readonly checkLabel: string;
  readonly output: 'change-suggestion' | 'annotation' | 'judgment';
  /** The clause's text, or a local rule's id; `null` when the item records none that can be read. */
  readonly rule: string | null;
  readonly replacement: string | null;
  /** The review withheld its proposal, because 本处保留 or a Book rule already stood at the place. `output` and `replacement` then say nothing. */
  readonly held: boolean;
  /** The finding's note or the judgement's claim. */
  readonly statement: string;
  readonly choice: Exclude<ReviewLedgerDecisionChoice, 'withdraw'> | null;
}

export interface ReturnedIdentityItem {
  readonly old: ReturnedQuestion & { readonly note: string | null; readonly decidedInRevision: number | null;
    /** The decision was recorded after the ledger revision the delivery was made from. */
    readonly decidedAfterDelivery: boolean };
  readonly places: ReadonlyArray<ReturnedPlaceComparison>;
  readonly words: ReturnedVerdict;
  readonly context: ReturnedVerdict;
  readonly decisionType: ReturnedVerdict;
  /** The one new item with the same question at the same place; `null` unless all three are `same`. */
  readonly matched: ReturnedQuestion | null;
  /** New items at or across the same words that are not it, or that leave the choice open. */
  readonly rivals: ReadonlyArray<ReturnedQuestion>;
  /** `local-match`: all three are `same` and the return is traced. Everything else waits for the editor, with every reason. */
  readonly state: 'local-match' | 'review';
  readonly reasons: ReadonlyArray<ReturnedReason>;
}

export interface ReturnedLedgerRef { readonly ledgerId: string; readonly revision: number; readonly reviewRunId: string }

/** Why the import records do not tie the returned manuscript to this delivery. */
export type ReturnedTraceGap = 'no-import-record' | 'lineage-unconfirmed' | 'lineage-elsewhere' | 'delivered-not-ancestor' | 'later-delivery';

export interface ReturnedIdentityComparison {
  readonly status: 'compared';
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly delivered: { readonly exportId: string; readonly deliveredAt: string; readonly revisionId: string; readonly revisionLabel: string;
    /** The ledger as it stands now, whose decisions count, and the revision the delivery was made from. */
    readonly ledger: ReturnedLedgerRef; readonly deliveredLedgerRevision: number };
  readonly returned: { readonly revisionId: string; readonly revisionLabel: string; readonly reimportRecordId: string | null; readonly importedAt: string | null;
    /** The new review's ledger; `null` leaves every `decisionType` unverified. */
    readonly ledger: ReturnedLedgerRef | null };
  /** `import-consistent`: the records agree with a reply to this delivery. They cannot prove one ({@link RETURNED_IDENTITY_OWED}). */
  readonly trace: { readonly state: 'import-consistent'; readonly gaps: readonly [] }
    | { readonly state: 'unproven'; readonly gaps: ReadonlyArray<{ readonly code: ReturnedTraceGap; readonly detail: string }> };
  /** In the old ledger's order. No item asked for is ever left out. */
  readonly items: ReadonlyArray<ReturnedIdentityItem>;
}

export type ReturnedRefusalCode =
  | 'delivery-not-found' | 'not-delivered' | 'delivered-text-missing' | 'old-ledger-missing' | 'subject-not-found'
  | 'return-not-found' | 'return-other-manuscript' | 'return-before-delivery'
  | 'returned-text-missing' | 'target-not-from-return' | 'new-review-mismatch' | 'record-damaged';

/** Nothing was compared: the records do not belong together, or cannot be read. */
export interface ReturnedIdentityRefusal {
  readonly status: 'refused';
  readonly code: ReturnedRefusalCode;
  readonly reason: string;
  readonly recovery: string;
}

export type ReturnedIdentityResult = ReturnedIdentityComparison | ReturnedIdentityRefusal;
