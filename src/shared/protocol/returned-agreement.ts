import type { DeliveryScope } from './delivery-drafts.js';
import type { ContentRange } from './editorial-content.js';
import type { ReturnedPremiseItem } from './returned-premises.js';
import type { ClaimedReply, SentMember, SentThread } from './returned-threads.js';

/** One proposal in the author's delivered outline. The scope always names the old manuscript. */
export interface AgreementRef {
  scope: DeliveryScope;
  exportId: string;
  threadId: string;
}

export type AgreementState = 'proposed' | 'objected' | 'consensus' | 'retained' | 'escalated';
export type AgreementAction = 'propose' | 'object' | 'agree' | 'retain' | 'escalate' | 'reopen';

export interface AgreementTerms {
  appliesTo: string;
  /** Empty when the editor records no exception. */
  exceptions: string;
}

export interface LockedAgreement extends AgreementRef, AgreementTerms {
  revision: number;
  state: 'consensus' | 'retained';
  members: readonly SentMember[];
}

/** One settled passage, where its words stand in the manuscript now (Issue #1935). It protects that place from everything but the editor's own typing. */
export interface AgreedPlace extends AgreementTerms {
  readonly ref: AgreementRef;
  readonly state: 'consensus' | 'retained';
  readonly revision: number;
  readonly quote: string;
  /** When and on what it was settled, as the exchange records it. */
  readonly basis: string;
  readonly ranges: readonly ContentRange[];
  /** The words themselves are no longer there, so the paragraphs they stood in are held whole. */
  readonly changed: boolean;
}

/** A separate exchange with the author, identified by the editor. Never inferred from a Word label. */
export type AuthorCommunication = {
  kind: 'communication';
  channel: 'email' | 'phone' | 'meeting' | 'message';
  date: string;
  reference: string;
  words: string;
};

export const AUTHOR_CHANNEL_LABELS: Readonly<Record<AuthorCommunication['channel'], string>> = { email: '邮件', phone: '电话', meeting: '面谈', message: '消息' };

export type AgreementSource = { kind: 'reply'; replyId: string; revision: number } | AuthorCommunication;

export type RecordAgreementInput = {
  ref: AgreementRef;
  expectedRevision: number;
  clientCommandId: string;
} & (
  | ({ action: 'propose' } & AgreementTerms)
  | ({ action: 'object' | 'agree' | 'retain' | 'escalate'; source: AgreementSource } & AgreementTerms)
  | { action: 'reopen'; reason: string }
);

export interface AgreementEntry extends AgreementTerms {
  revision: number;
  action: AgreementAction;
  state: AgreementState;
  actor: '本机编辑';
  recordedAt: string;
  source: { kind: 'delivery' } | { kind: 'editor'; reason: string } | AuthorCommunication
    | { kind: 'reply'; replyId: string; revision: number; returnId: string; body: string; writtenAt: string | null };
  /** A correction changes the standing of this evidence, never the historical record or the lock. */
  sourceProblem: string | null;
}

export interface AgreementView {
  ref: AgreementRef;
  delivery: ClaimedReply['delivery'];
  thread: SentThread;
  revision: number;
  state: AgreementState | null;
  history: readonly AgreementEntry[];
  locked: boolean;
  /** The earlier exchange to reopen when its members were sent again. */
  lockedBy: LockedAgreement | null;
  actions: readonly AgreementAction[];
  /** Includes changes after acknowledgement and explicit 未记录依据 for absent premises. */
  premises: readonly ReturnedPremiseItem[];
  /** Pending change IDs from premises, acknowledged explicitly by the editor. */
  reminders: readonly string[];
}

export interface AcknowledgeAgreementInput {
  ref: AgreementRef;
  expectedRevision: number;
  changeId: string;
}

export interface ReturnedAgreementApi {
  readAgreement(ref: AgreementRef): Promise<AgreementView>;
  listLockedAgreements(scope: DeliveryScope): Promise<LockedAgreement[]>;
  listAgreedPlaces(input: { bookId: string; branchId: string }): Promise<AgreedPlace[]>;
  recordAgreement(input: RecordAgreementInput): Promise<AgreementView>;
  acknowledgeAgreement(input: AcknowledgeAgreementInput): Promise<AgreementView>;
}
