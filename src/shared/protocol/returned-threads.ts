import type { AuthorOutlinePreview, ChooseAuthorOutlineInput, DeliveryKey, DeliveryMember, DeliveryRef, OutlineReceipt } from './delivery-drafts.js';
import type { ContentAnchor } from './editorial-content.js';

/**
 * Replies the author wrote in Word on an outline that was sent (Issue #1905; ADR 0113 §4, editor-surfaces §13.6). Import this file
 * directly; `protocol.ts` does not re-export it until the IPC slice does.
 *
 * A reply is never consent. It carries no outcome of the exchange: the editor records that in the Author Agreement Record.
 */

/** The one visible sentence of each comment the author answers. It is fixed wording and says nothing about the review. */
export const REPLY_PROMPT = '请在这条批注下回复。';
export const REPLY_OUTLINE_FILE_NAME = '作者讨论提纲（可回复）.docx';

/** One ledger item behind a sent point. Editor-only: none of this is written to the file. */
export interface SentMember {
  id: string;
  kind: DeliveryMember['kind'];
  memberIds: readonly string[];
  location: string;
  /** The verified passage in the manuscript revision the outline was made from. */
  anchor: ContentAnchor;
}

/** One exchange: the words sent for one discussion point, and what they were about. */
export interface SentThread {
  threadId: string;
  pointId: string;
  /** Exactly the paragraphs the comment stands on, and the sent paragraphs next to them. */
  words: readonly string[];
  before: string;
  after: string | null;
  members: readonly SentMember[];
}

/** One exported author outline, and whether the editor recorded it as delivered. Exporting is never delivery. */
export interface SentOutline {
  exportId: string;
  key: DeliveryKey;
  version: number;
  ledgerRevision: number;
  fileName: string;
  payloadSha256: string;
  approvedAt: string;
  outcome: OutlineReceipt['outcome'];
  deliveredAt: string | null;
  /** Null for an ordinary outline: its replies cannot be matched and are never guessed. */
  threads: readonly SentThread[] | null;
}

export interface ReplyOutlinePreview extends AuthorOutlinePreview {
  /** What the file shows beside `paragraphs`: one comment with this wording on each of these paragraph ranges (end exclusive). */
  prompt: string;
  comments: readonly { from: number; to: number }[];
}

export type ReplyProblemCode =
  | 'thread-copied' | 'thread-altered' | 'words-changed' | 'context-changed' | 'passage-unverified'
  | 'not-a-reply' | 'parent-missing' | 'parent-loop' | 'identity-repeated' | 'misplaced' | 'empty';

/** Why a reply stays 待认领, and what the editor can do about it. */
export interface ReplyProblem {
  code: ReplyProblemCode;
  message: string;
  next: string;
}

/** Who wrote the reply, as the editor confirmed it. The name shown in Word is never enough. */
export type ReplySource = { kind: 'author' } | { kind: 'other'; label: string };

/**
 * - `held`: 待认领; its link, words or context did not check out. It cannot be claimed.
 * - `unidentified`: 待认领; everything checked out except who wrote it.
 * - `claimed`: the editor confirmed who wrote it.
 */
export type ReplyState = 'held' | 'unidentified' | 'claimed';

export interface ReturnedReply {
  /** The deduplication identity: the same reply read again, moved or renumbered keeps it. */
  replyId: string;
  exportId: string;
  /** The exchange it answers. Null when the file does not establish one. */
  threadId: string | null;
  /** The reply it answers; null when it answers the sent comment itself or when that is not known. */
  parentId: string | null;
  /** As written in the file. Shown to the editor, never used to recognise anyone. */
  authorLabel: string | null;
  writtenAt: string | null;
  body: string;
  /** The comment also holds something AI7 cannot show, such as a picture. */
  incomplete: boolean;
  state: ReplyState;
  problems: readonly ReplyProblem[];
  /** Claimed replies of the same exchange with the same wording. Claiming another one asks the editor to say it is distinct. */
  repeats: readonly string[];
  source: ReplySource | null;
  /** Grows with each confirmation; 0 before the first. */
  revision: number;
  /** The returned file this reading rests on. A later file never takes it away. */
  returnId: string;
}

export interface ReturnedFile {
  returnId: string;
  exportId: string;
  sha256: string;
  bytes: number;
  receivedAt: string;
  /** True when these exact bytes had been read before; nothing was recorded again. */
  known: boolean;
  /** Sent exchanges the author removed from the file. */
  missingThreadIds: readonly string[];
  /** This file's replies, in the order of the file. */
  replies: readonly ReturnedReply[];
}

export interface ReceiveReturnedInput {
  bookId: string;
  /** The delivered outline the editor chose. Omit it to let the file name its own; a wrong one is always refused. */
  exportId?: string;
}

export interface ConfirmReplyInput {
  bookId: string;
  replyId: string;
  /** Null takes the confirmation back. */
  source: ReplySource | null;
  /** The revision the editor saw. */
  revision: number;
  /** The editor says this is another reply although its wording repeats a claimed one. */
  distinct?: boolean;
}

/** A claimed reply with what was sent, for the Author Agreement Record. `replyId` with `revision` names the evidence. */
export interface ClaimedReply {
  reply: ReturnedReply;
  thread: SentThread;
  delivery: Omit<SentOutline, 'threads'>;
}

/** The native pickers belong to main. Neither a path nor document bytes come from the renderer. */
export interface ReturnedThreadsApi {
  previewReplyOutline(ref: DeliveryRef): Promise<ReplyOutlinePreview>;
  chooseReplyOutlineExport(input: ChooseAuthorOutlineInput): Promise<OutlineReceipt | { outcome: 'cancelled' }>;
  listSentOutlines(bookId: string): Promise<SentOutline[]>;
  chooseReturnedOutline(input: ReceiveReturnedInput): Promise<ReturnedFile | { outcome: 'cancelled' }>;
  listReturnedReplies(input: { bookId: string; exportId?: string }): Promise<ReturnedReply[]>;
  confirmReturnedReply(input: ConfirmReplyInput): Promise<ReturnedReply>;
}
