import type { DeliveryDraft, DeliveryField, DeliveryRef, DeliveryScope, DeliveryStatus } from './delivery-drafts.js';
import type { SentMember } from './returned-threads.js';

/**
 * 逐段对照作者提纲 (Issue #1909; ADR 0113 §5, editor-surfaces §13.6): the delivered outline of the last round beside what this round's
 * ledger proposes. Opening it writes nothing. Confirming writes one new version of this round's ordinary author outline, so reading,
 * editing, undo, preview and export stay with `delivery-drafts.ts`. Import this file directly; `protocol.ts` does not re-export it yet.
 *
 * The renderer names records and says what the editor chose. It never reports an identity, a standing or a lock: each is read again by
 * the service, also while confirming.
 */
export interface ReturnedOutlineRequest {
  /** The outline recorded as delivered (`OutlineReceipt.exportId`). */
  exportId: string;
  /** The reimport that brought the manuscript back. The editor's confirmation that it answers this delivery is read from its record. */
  reimportRecordId: string;
  /** This round: the returned revision and its new review. */
  scope: DeliveryScope;
  /** 认领: the editor says two items are the same one although the checks could not. Open the comparison again after each change. */
  claims: readonly ReturnedOutlineClaim[];
}

export interface ReturnedOutlineClaim {
  /** `ReturnedOutlinePoint.lastId` of a point that is `unsettled`. */
  lastId: string;
  /** One of its `candidates`. */
  toId: string;
}

/** What the editor reads: what is the matter, and what lets it go on. */
export interface ReturnedOutlineReason {
  code: string;
  detail: string;
  recovery: string;
}

/** What the two rounds did to one paragraph. `missing`: this round has no matching item, so there is nothing to compare with. */
export type ReturnedOutlineChange = 'none' | 'proposal' | 'hand' | 'both' | 'missing';

export interface ReturnedOutlineField {
  field: DeliveryField;
  /** The words in the delivered version; null when this point was not sent. */
  sent: string | null;
  /** Last round's generated words and the editor's own, as last saved. Null for a point that is new. */
  generated: string | null;
  handEdit: string | null;
  /** The editor's own words already saved in this round's draft; null without any. */
  current: string | null;
  /** This round's suggestion; null without a settled counterpart. */
  proposal: string | null;
  change: ReturnedOutlineChange;
  /** The words that stand when the editor chooses nothing here. A suggestion is never among them unless it was already there. */
  result: string;
  /** What may be chosen instead. A locked point never offers `proposal`. */
  choices: readonly ReturnedOutlineUse[];
}

/** `proposal` adopts this round's suggestion; `last` goes back to last round's words. */
export type ReturnedOutlineUse = 'proposal' | 'last';

/** 双方共识 or 尊重作者保留, as the Author Agreement Record holds it. */
export interface ReturnedOutlineLock {
  scope: DeliveryScope;
  exportId: string;
  threadId: string;
  revision: number;
  state: 'consensus' | 'retained';
  appliesTo: string;
  exceptions: string;
  members: readonly SentMember[];
}

export interface ReturnedOutlineCandidate {
  id: string;
  location: string;
  excerpt: string | null;
  question: string;
  /** It stands at, or asks about, the old item's words. Nothing more is known. */
  suggested: boolean;
}

/**
 * - `carried`: last round's point stands on its item of this round.
 * - `aside`: no settled counterpart; its words are kept in this round's draft, unselected and refused by every export.
 * - `left`: not taken over; it stays readable in last round's outline. Only untouched suggestions, or what the editor leaves out.
 * - `new`: this round's own item. It is never selected here.
 */
export type ReturnedOutlineOutcome = 'carried' | 'aside' | 'left' | 'new';

export interface ReturnedOutlinePoint {
  /** The point in this round's draft, which the choices name. For `left`, last round's. */
  id: string;
  lastId: string | null;
  /** A merged point lists its members; they are listed as points of their own too, with the words a split gives back. */
  memberIds: readonly string[];
  outcome: ReturnedOutlineOutcome;
  /** `matched` by the recorded checks, `claimed` by the editor, or `unsettled`. Null for a merged or new point. */
  identity: 'matched' | 'claimed' | 'unsettled' | null;
  /** Why it is not settled, or what else the editor should see. Empty never means unverified. */
  reasons: readonly ReturnedOutlineReason[];
  /** This round's free items that may be claimed for an `unsettled` point, the suggested ones first. */
  candidates: readonly ReturnedOutlineCandidate[];
  lastLocation: string | null;
  location: string | null;
  selected: boolean;
  /** Protected until the editor reopens the exchange itself. */
  lock: ReturnedOutlineLock | null;
  fields: readonly ReturnedOutlineField[];
}

export interface ReturnedOutline {
  request: ReturnedOutlineRequest;
  deliveredAt: string;
  /** The version that was sent, and last round's newest saved one, which the comparison starts from. */
  sent: DeliveryRef;
  last: DeliveryRef;
  /** This round's draft as it was read. */
  ref: DeliveryRef;
  status: DeliveryStatus;
  /** Why nothing can be confirmed now. Something that could not be checked stands here, and never reads as unchanged. */
  problems: readonly ReturnedOutlineReason[];
  points: readonly ReturnedOutlinePoint[];
  /** Covers everything above and every record behind it. */
  digest: string;
}

export interface ConfirmReturnedOutlineInput {
  /** `ReturnedOutline.request` and `digest` as shown. A changed record anywhere refuses the whole confirmation. */
  request: ReturnedOutlineRequest;
  digest: string;
  /** Only where something is to change; every paragraph not named keeps its `result`. */
  choices: readonly { id: string; field: DeliveryField; use: ReturnedOutlineUse }[];
  /** `aside` points the editor does not take over. Never a locked point or a member of a merged one. */
  leave: readonly string[];
}

export interface ReturnedOutlineApi {
  openReturnedOutline(request: ReturnedOutlineRequest): Promise<ReturnedOutline>;
  confirmReturnedOutline(input: ConfirmReturnedOutlineInput): Promise<DeliveryDraft>;
}
