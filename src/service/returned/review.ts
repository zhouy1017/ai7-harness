import type { DatabaseSync } from 'node:sqlite';
import type { ReturnedReviewOperation, ReturnedReviewOperationMap, ReturnedReviewView } from '../../shared/protocol/returned-review.js';
import type { DeliveryScope } from '../../shared/protocol/delivery-drafts.js';
import type { DeliveryEnvironment } from '../delivery-drafts.js';
import type { ReviewLedgers } from '../review/review-ledger.js';
import { requireStore } from '../store-records.js';
import { ReturnedAgreements } from './agreement.js';
import { ReturnedIdentity } from './identity.js';
import { OutlineLocks, ReturnedOutlines } from './outline.js';
import type { LockedPoint } from './outline-locks.js';
import { readReturnedPremises } from './premises.js';
import { ReturnedLinks } from './review-links.js';
import { ReturnedThreads } from './threads.js';

/** What every owner below shares with the delivery drafts: one authority connection, one ledger and one answer about permission. */
export interface ReturnedReviewHost {
  readonly db: DatabaseSync;
  readonly ledgers: ReviewLedgers;
  readonly env: DeliveryEnvironment;
}

type Operations = { readonly [Name in ReturnedReviewOperation]: (input: ReturnedReviewOperationMap[Name]['input']) =>
  ReturnedReviewOperationMap[Name]['output'] | Promise<ReturnedReviewOperationMap[Name]['output']> };

/**
 * 返稿续审, carried from the request loop to the module that owns each step (Issue #1912). It joins them and decides nothing: where a
 * passage stands, what an agreement locks and whether an import answers a delivery are read from their own records each time.
 */
export class ReturnedReview {
  readonly #host: ReturnedReviewHost;
  readonly #identity: ReturnedIdentity;
  readonly #threads: ReturnedThreads;
  readonly #agreements: ReturnedAgreements;
  readonly #links: ReturnedLinks;
  readonly #locks: OutlineLocks;
  readonly #outlines: ReturnedOutlines;

  constructor(host: ReturnedReviewHost) {
    const { db, env, ledgers } = this.#host = host;
    this.#identity = new ReturnedIdentity(db, { ledgers });
    this.#threads = new ReturnedThreads(db, env);
    this.#agreements = new ReturnedAgreements(db, env);
    this.#links = new ReturnedLinks(db, env);
    this.#locks = new OutlineLocks(db, { ledgers, identity: this.#identity, agreements: this.#agreements });
    this.#outlines = new ReturnedOutlines(db, env, { ledgers, identity: this.#identity, agreements: this.#agreements, confirmedReturn: (link) => this.#links.confirmedReturn(link) });
  }

  /** For `DeliveryEnvironment.protectedMembers`: what the author and the editor settled holds in every author outline of the Book. */
  protectedMembers(scope: DeliveryScope, members: readonly LockedPoint[]): ReadonlySet<string> {
    return this.#locks.protectedMembers(scope, members);
  }

  run<Name extends ReturnedReviewOperation>(operation: Name, input: ReturnedReviewOperationMap[Name]['input']): ReturnType<Operations[Name]> {
    return (this.#operations[operation] as (value: typeof input) => ReturnType<Operations[Name]>)(input);
  }

  readonly #operations: Operations = {
    inspectReturnedReview: ({ bookId }) => this.#view(bookId),
    previewReturnedLink: (key) => this.#links.preview(key),
    confirmReturnedLink: (input) => { this.#links.confirm(input); return this.#view(input.bookId); },
    withdrawReturnedLink: (input) => { this.#links.withdraw(input); return this.#view(input.bookId); },

    compareReturned: (input) => this.#identity.compare(input),
    readReturnedPremises: (input) => readReturnedPremises(this.#host.db, input),

    previewReplyOutline: (ref) => this.#threads.previewReplyOutline(ref),
    exportReplyOutline: ({ destination, ...input }) => this.#threads.exportReplyOutline(input, destination),
    listSentOutlines: ({ bookId }) => this.#threads.listSentOutlines(bookId),
    receiveReturnedOutline: ({ path, ...input }) => this.#threads.receive(input, path),
    listReturnedReplies: (input) => this.#threads.listReplies(input),
    confirmReturnedReply: (input) => this.#threads.confirmReply(input),

    readAgreement: (ref) => this.#agreements.readAgreement(ref),
    listLockedAgreements: (scope) => this.#agreements.listLockedAgreements(scope),
    recordAgreement: (input) => this.#agreements.recordAgreement(input),
    acknowledgeAgreement: (input) => this.#agreements.acknowledgeAgreement(input),

    openReturnedOutline: (request) => this.#outlines.open(request),
    confirmReturnedOutline: (input) => this.#outlines.confirm(input),
  };

  /** Every list comes from the saved records, so a window that opens again shows what stands and not what it remembers. */
  #view(bookId: string): ReturnedReviewView {
    const { db, env } = this.#host;
    requireStore(db.prepare('SELECT 1 FROM books WHERE book_id = ?').get(bookId) !== undefined, 'BOOK_NOT_FOUND', '图书不存在。');
    const { deliveries, returns } = this.#identity.sources(bookId);
    return { bookId, returns, confirmations: this.#links.list(bookId),
      deliveries: deliveries.filter(({ revisionId, reviewRunId }) => env.allowed({ bookId, revisionId, runId: reviewRunId }, 'read') === true) };
  }
}
