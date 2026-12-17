import type { ChooseAuthorOutlineInput, DeliveryDraft, DeliveryRef, DeliveryScope, OutlineReceipt } from './delivery-drafts.js';
import type { AcknowledgeAgreementInput, AgreedPlace, AgreementRef, AgreementView, LockedAgreement, RecordAgreementInput } from './returned-agreement.js';
import type { ContinuationOperationMap } from './returned-continuation.js';
import type { ReturnedIdentityInput, ReturnedIdentityResult, ReturnedIdentitySources, ReturnedTraceGap } from './returned-identity.js';
import type { ConfirmReturnedOutlineInput, ReturnedOutline, ReturnedOutlineRequest } from './returned-outline.js';
import type { ReturnedPremises, ReturnedPremisesRequest } from './returned-premises.js';
import type { ConfirmReplyInput, ReceiveReturnedInput, ReplyOutlinePreview, ReturnedFile, ReturnedReply, ReturnedThreadsApi, SentOutline } from './returned-threads.js';

/**
 * 返稿续审 over IPC (Issue #1912, protocol 210; editor-surfaces §13.6). The calls keep the names and types of the modules that own
 * them (#1903, #1904, #1905, #1908, #1909, #1911). This file adds one fact of its own: the editor's confirmation that one reimport is the answer to one recorded delivery.
 *
 * Reopening a Book, a window reads `inspectReturnedReview` first. Its lists come from the saved delivery and reimport records, so
 * nothing has to be remembered by the window.
 */

/** One delivery, one reimport of the same Book, and the manuscript revision this round works on. Only names: the service reads the rest. */
export interface ReturnedLinkKey {
  readonly bookId: string;
  /** `OutlineReceipt.exportId` of an author outline recorded as delivered. */
  readonly exportId: string;
  readonly reimportRecordId: string;
  /** What the reimport produced, or a later revision made from it. A revision that went through another reimport belongs to that one. */
  readonly revisionId: string;
}

export interface ConfirmedReturn extends ReturnedLinkKey {
  readonly confirmationId: string;
  readonly confirmedAt: string;
}

/** Why a relation cannot be confirmed, or no longer stands, and what the editor can do. */
export interface ReturnedLinkProblem {
  readonly code: string;
  readonly detail: string;
  readonly recovery: string;
}

/**
 * What the records leave for the editor to answer for. Confirming repeats exactly these codes, so nobody confirms past one that was not
 * shown. The other trace gaps say that the records contradict the relation, and those are never confirmed.
 */
export type ReturnedLinkDoubt = Extract<ReturnedTraceGap, 'lineage-unconfirmed' | 'later-delivery'>;

export interface ReturnedLinkPreview {
  readonly key: ReturnedLinkKey;
  /** Empty when it may be confirmed now. */
  readonly problems: readonly ReturnedLinkProblem[];
  readonly doubts: readonly { readonly code: ReturnedLinkDoubt; readonly detail: string }[];
  /** The confirmation that stands for this return. With another delivery it has to be withdrawn first; it is never replaced. */
  readonly standing: ConfirmedReturn | null;
}

export interface ConfirmReturnInput extends ReturnedLinkKey {
  readonly clientCommandId: string;
  /** Every `ReturnedLinkPreview.doubts` code as shown. */
  readonly doubts: readonly ReturnedLinkDoubt[];
}

export interface WithdrawReturnInput {
  readonly bookId: string;
  readonly confirmationId: string;
  readonly clientCommandId: string;
  readonly reason: string;
}

/** A finished or running whole review of this round that has a ledger. */
export interface ReturnedRoundReview {
  readonly reviewRunId: string;
  readonly ledgerId: string;
  readonly revisionId: string;
  readonly revisionLabel: string;
}

export interface ReturnedConfirmation extends ConfirmedReturn {
  /**
   * - `standing`: the saved records still bear it out.
   * - `doubtful`: they no longer do; `problem` says why. Nothing may rest on it until it stands again.
   * - `withdrawn`: the editor took it back. What was decided, agreed or drafted meanwhile is untouched.
   */
  readonly state: 'standing' | 'doubtful' | 'withdrawn';
  readonly doubts: readonly ReturnedLinkDoubt[];
  readonly problem: ReturnedLinkProblem | null;
  readonly withdrawn: { readonly at: string; readonly reason: string } | null;
  /** The newest saved revision this confirmation holds for: what `revisionId` names when a new round of checks begins. */
  readonly latestRevisionId: string;
  /** Newest first. The first one is the round to show; none means the check is still owed. Empty unless `standing`. */
  readonly reviews: readonly ReturnedRoundReview[];
}

/** What a window shows when it opens or opens again. `deliveries` and `returns` are what there is to choose from and prove no relation. */
export interface ReturnedReviewView extends ReturnedIdentitySources {
  readonly bookId: string;
  /** Every confirmation ever made, newest first. */
  readonly confirmations: readonly ReturnedConfirmation[];
}

/** `previewContinuation` sends nothing. `launchContinuation` starts exactly the plan that was shown, through the one owner of review starts. */
export interface ReturnedReviewOperationMap extends ContinuationOperationMap {
  inspectReturnedReview: { input: { bookId: string }; output: ReturnedReviewView };
  previewReturnedLink: { input: ReturnedLinkKey; output: ReturnedLinkPreview };
  /** Repeating the command, or confirming a relation that already stands, answers with the standing one and records nothing. */
  confirmReturnedLink: { input: ConfirmReturnInput; output: ReturnedReviewView };
  withdrawReturnedLink: { input: WithdrawReturnInput; output: ReturnedReviewView };

  compareReturned: { input: ReturnedIdentityInput; output: ReturnedIdentityResult };
  readReturnedPremises: { input: ReturnedPremisesRequest; output: ReturnedPremises };

  previewReplyOutline: { input: DeliveryRef; output: ReplyOutlinePreview };
  listSentOutlines: { input: { bookId: string }; output: SentOutline[] };
  listReturnedReplies: { input: { bookId: string; exportId?: string }; output: ReturnedReply[] };
  confirmReturnedReply: { input: ConfirmReplyInput; output: ReturnedReply };
  /** Main alone calls these two, with the path its own dialog returned. No window has a call that takes a path. */
  exportReplyOutline: { input: ChooseAuthorOutlineInput & { readonly destination: string }; output: OutlineReceipt };
  receiveReturnedOutline: { input: ReceiveReturnedInput & { readonly path: string }; output: ReturnedFile };

  readAgreement: { input: AgreementRef; output: AgreementView };
  listLockedAgreements: { input: DeliveryScope; output: LockedAgreement[] };
  listAgreedPlaces: { input: { bookId: string; branchId: string }; output: AgreedPlace[] };
  recordAgreement: { input: RecordAgreementInput; output: AgreementView };
  acknowledgeAgreement: { input: AcknowledgeAgreementInput; output: AgreementView };

  openReturnedOutline: { input: ReturnedOutlineRequest; output: ReturnedOutline };
  confirmReturnedOutline: { input: ConfirmReturnedOutlineInput; output: DeliveryDraft };
}
export type ReturnedReviewOperation = keyof ReturnedReviewOperationMap;

type Call<Name extends ReturnedReviewOperation> = (input: ReturnedReviewOperationMap[Name]['input']) => Promise<ReturnedReviewOperationMap[Name]['output']>;
/** What a window may ask. `listSentOutlines` takes `{ bookId }` like every other Book call; main's two path calls become its two choices. */
export type ReturnedReviewRendererApi = { [Name in Exclude<ReturnedReviewOperation, 'exportReplyOutline' | 'receiveReturnedOutline'>]: Call<Name> } &
  Pick<ReturnedThreadsApi, 'chooseReplyOutlineExport' | 'chooseReturnedOutline'>;

/** Answers that name every paragraph, reply or member of a Book may outgrow one frame, and cross as parts. */
export const RETURNED_REVIEW_PARTED_OPERATIONS = [
  'inspectReturnedReview', 'confirmReturnedLink', 'withdrawReturnedLink', 'compareReturned', 'readReturnedPremises', 'previewReplyOutline',
  'listSentOutlines', 'listReturnedReplies', 'receiveReturnedOutline', 'readAgreement', 'listLockedAgreements', 'listAgreedPlaces', 'recordAgreement', 'acknowledgeAgreement',
  'openReturnedOutline', 'confirmReturnedOutline', 'inspectContinuation', 'previewContinuation',
] as const satisfies readonly ReturnedReviewOperation[];
