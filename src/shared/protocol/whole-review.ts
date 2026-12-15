import type { ProcedureDefinitionPin } from './procedures.js';
import type { LocalCheckOptions } from './procedures.js';
import type { ReviewRunScopeRequest } from './review-runs.js';
import type { DecideReviewLedgerInput, ReviewLedgerProjection, ReviewLedgerRevisionSummary, ReviewLedgerWriteResult, ReviewLedgerWriteTarget } from './review-ledger.js';
import type { AuthorOutlinePreview, ChooseAuthorOutlineInput, DeliveryChange, DeliveryDraft, DeliveryDraftApi, DeliveryKey, DeliveryRef, DeliveryScope, DeliveryStatus, OutlineReceipt } from './delivery-drafts.js';
import type { EditorialContentGroupId, EditorialContentView } from './editorial-content.js';
import type { LightEditChange, LightEditChoice, LightEditConfirmation, LightEditPreview } from './light-edit.js';

/**
 * 全面审阅 → 统一审阅底账 → 整理交付 over IPC (Wave 1, protocol 209). Each operation is one owner's own command carried across the
 * process boundary: the ledger's (#1880), the delivery drafts' (#1881), the built-in content's (#1882), the whole review's offer
 * (#1884) and the exact proofreading batch's (#1885). Every one names the window's Book; main refuses another Book's, and the
 * service checks the identities again. Nothing here starts a review: that stays `launchReviewRun` with the offer's own input.
 *
 * A decision in the ledger never edits the manuscript, and an edit never records a decision.
 */

/** The one procedure that is 全面审阅. A start that names it is held to its manuscript gate and to the preview the editor read. */
export const COMPREHENSIVE_REVIEW_PROCEDURE_ID = 'ai7-procedure/comprehensive-review';

/**
 * What one start of 全面审阅 hands to `previewTaskLaunch` and then, beside that preview's `startReceipt`, to `launchReviewRun`. The
 * service runs this version for that one review; the Book's own procedure choices are neither needed nor changed. No delivery purpose
 * exists in it.
 */
export interface ComprehensiveReviewStart {
  readonly procedureDefinition: ProcedureDefinitionPin;
  readonly categoryIds: readonly string[];
  readonly scope: ReviewRunScopeRequest;
  readonly localCheck: LocalCheckOptions;
  /** The text the editor confirmed has no chapter titles; absent where it has them. */
  readonly confirmedWithoutChapters?: string;
}
export type ComprehensiveReviewOfferProjection =
  | { readonly state: 'ready'; readonly launch: ComprehensiveReviewStart;
      /** What can run with no connection: one finished check, never a whole review. */
      readonly offline: Omit<ComprehensiveReviewStart, 'procedureDefinition' | 'confirmedWithoutChapters'> }
  | { readonly state: 'needs-confirmation' | 'blocked';
      /** The exact text this answer read: what an editor confirms, and nothing edited since. */
      readonly manuscript: string | null;
      readonly issues: ReadonlyArray<{ readonly code: 'chapter-missing' | 'chapter-empty' | 'text-garbled' | 'manuscript-empty' | 'no-chapter-headings';
        readonly detail: string; readonly blockId: string | null }> };

export interface ReviewLedgerView {
  /** `revision` 0 is a reading of a Run nobody opened a ledger on: it can be read and not decided, and no delivery starts from it. */
  readonly ledger: ReviewLedgerProjection;
  /** Every revision of the ledger, oldest first; empty at revision 0. */
  readonly history: ReadonlyArray<ReviewLedgerRevisionSummary>;
}

/** An editor's choice about the built-in content. `bookId` `null` is the house's; `expectedSequence` is the view's it was made on. */
export interface ChooseEditorialContentInput {
  readonly bookId: string | null;
  readonly groupId: EditorialContentGroupId;
  readonly version: number;
  readonly ruleId: string | null;
  readonly action: 'enable' | 'disable' | 'adopt' | 'withdraw';
  readonly reason: string;
  readonly expectedSequence: number;
}

/**
 * Where a window asks to proofread. The service derives the exact `LightEditScope` from the ledger of `reviewRunId`; the manuscript and
 * branch are the window's own, which main holds to that window's capability and the service holds to the ledger's.
 */
export interface LightEditTarget {
  readonly bookId: string;
  readonly reviewRunId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
}

export interface WholeReviewOperationMap {
  offerComprehensiveReview: { input: { bookId: string; localCheck: LocalCheckOptions; confirmedWithoutChapters: string | null }; output: ComprehensiveReviewOfferProjection };
  /** `reviewRunId` `null` reads the Book's newest ledger, whatever manuscript it was made on: `ledger.freshness` says which. */
  inspectReviewLedger: { input: { bookId: string; reviewRunId: string | null; revision: number | null }; output: ReviewLedgerView | null };
  /**
   * Call before a ledger is shown: it opens the ledger of a started whole review, lets a later review fill a gap, or appends what the
   * checks and sources say since. Safe to repeat while the review runs, and not needed after a decision. `null`: the Run is no
   * whole review's and belongs to no ledger.
   */
  syncReviewLedger: { input: { bookId: string; reviewRunId: string }; output: ReviewLedgerWriteResult | null };
  attachReviewLedgerRun: { input: ReviewLedgerWriteTarget & { readonly reviewRunId: string }; output: ReviewLedgerWriteResult };
  decideReviewLedger: { input: DecideReviewLedgerInput; output: ReviewLedgerWriteResult };

  inspectDelivery: { input: DeliveryScope; output: DeliveryStatus };
  readDeliveryDraft: { input: DeliveryKey; output: DeliveryDraft };
  changeDeliveryDraft: { input: { ref: DeliveryRef; change: DeliveryChange }; output: DeliveryDraft };
  previewAuthorOutline: { input: DeliveryRef; output: AuthorOutlinePreview };
  recordAuthorDelivery: { input: { key: DeliveryKey; exportId: string }; output: OutlineReceipt };
  /** Main alone calls this, with the path its own Save dialog returned. The renderer has no operation that takes a path. */
  exportAuthorOutline: { input: ChooseAuthorOutlineInput & { readonly destination: string }; output: OutlineReceipt };

  inspectEditorialContent: { input: { bookId: string | null }; output: EditorialContentView };
  chooseEditorialContent: { input: ChooseEditorialContentInput; output: EditorialContentView };

  previewLightEdit: { input: LightEditTarget; output: LightEditPreview };
  prepareLightEdit: { input: LightEditTarget & LightEditChoice; output: LightEditConfirmation };
  confirmLightEdit: { input: LightEditTarget & { readonly confirmationId: string }; output: LightEditChange };
}
export type WholeReviewOperation = keyof WholeReviewOperationMap;

type Call<Name extends WholeReviewOperation> = (input: WholeReviewOperationMap[Name]['input']) => Promise<WholeReviewOperationMap[Name]['output']>;
/** What a window may ask. Identical to the service's operations but for the export, whose place only main knows. */
export type WholeReviewRendererApi = { [Name in Exclude<WholeReviewOperation, 'exportAuthorOutline'>]: Call<Name> } &
  Pick<DeliveryDraftApi, 'chooseAuthorOutlineExport'>;

/** Answers that name every paragraph or member of a Book may outgrow one frame; they cross as parts like the preference library. */
export const WHOLE_REVIEW_PARTED_OPERATIONS = [
  'inspectReviewLedger', 'readDeliveryDraft', 'changeDeliveryDraft', 'previewAuthorOutline', 'previewLightEdit', 'prepareLightEdit', 'confirmLightEdit',
] as const satisfies readonly WholeReviewOperation[];
