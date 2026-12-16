import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryScope } from '../shared/protocol/delivery-drafts.js';
import type { LaunchPolicyProjection } from '../shared/protocol.js';
import type { LaunchContinuationInput } from '../shared/protocol/returned-continuation.js';
import type { ReturnedReviewOperationMap } from '../shared/protocol/returned-review.js';
import type { LightEditScope } from '../shared/protocol/light-edit.js';
import type { LightEditTarget, WholeReviewOperation, WholeReviewOperationMap } from '../shared/protocol/whole-review.js';
import { AnalysisError } from './analysis/canonical.js';
import { DeliveryDrafts, deliveryLedgerReader, type DeliveryEnvironment } from './delivery-drafts.js';
import { EditorialContentError, EditorialContentService } from './editorial-content/service.js';
import { lightEditProtections } from './editorial-content/light-edit-protections.js';
import { openLightEditService } from './light-edit-adapter.js';
import type { LightEditService } from './light-edit.js';
import { ExportLedgerError, type ManuscriptExportStore } from './manuscript-export.js';
import { manuscriptWriteAuthority } from './manuscript-write-authority.js';
import { BoundedStoreError } from './manuscript/bounded-kernel.js';
import type { ReplacementRevisionStores } from './replacement-revisions.js';
import { ReturnedReview, type ReturnedReviewCall, type ReturnedReviewHost } from './returned/review.js';
import { comprehensiveReviewLaunch } from './review/comprehensive-review.js';
import { ReviewLedgerError, ReviewLedgers } from './review/review-ledger.js';
import { StoreError, requireStore } from './store-records.js';

/** Live owners held by EditorialStore; this module opens no connection and keeps no record of its own. */
export interface WholeReviewHost {
  readonly stores: ReplacementRevisionStores;
  readonly dataRoot: string;
  readonly manuscriptExport: Pick<ManuscriptExportStore, 'requireAvailable'>;
  readonly lifetimeId: string;
  readonly launches: ReturnedReviewHost['launches'];
}

/**
 * 全面审阅 → 底账 → 整理交付 → 轻改, carried from the request loop to the module that owns each (Wave 1). It joins them and decides
 * nothing: a ledger decision goes to the ledger alone, an exact batch goes through the manuscript's own Apply alone, and neither
 * call reaches the other's records.
 */
export class WholeReview {
  readonly #host: WholeReviewHost;
  readonly #db: DatabaseSync;
  readonly #ledgers: ReviewLedgers;
  readonly #content: EditorialContentService;
  readonly #drafts: DeliveryDrafts;
  readonly #returned: ReturnedReview;
  /** The one proofreading view open. Another preview replaces it, and a confirmation ends it whatever it answers. */
  #lightEdit: { readonly key: string; readonly view: LightEditService } | null = null;
  #exportAvailable = false;

  constructor(host: WholeReviewHost) {
    this.#host = host;
    this.#db = host.stores.db;
    this.#ledgers = new ReviewLedgers(this.#db);
    this.#content = new EditorialContentService(this.#db);
    const env: DeliveryEnvironment = { dataRoot: host.dataRoot, manuscriptExport: host.manuscriptExport,
      readLedger: deliveryLedgerReader(this.#ledgers),
      allowed: (scope, action) => this.#allowed(scope) && (action !== 'export' || this.#exportAvailable),
      protectedMembers: (scope, members) => this.#returned.protectedMembers(scope, members) };
    this.#drafts = new DeliveryDrafts(this.#db, env);
    this.#returned = new ReturnedReview({ db: this.#db, ledgers: this.#ledgers, env, launches: host.launches });
  }

  /** `exportAvailable` is the selected External Export policy's answer for this start, never a renderer's. */
  run<Name extends WholeReviewOperation>(operation: Name, input: WholeReviewOperationMap[Name]['input'], exportAvailable: boolean): Promise<WholeReviewOperationMap[Name]['output']> {
    return this.#owned(exportAvailable, () => (this.#operations[operation] as (value: typeof input) => WholeReviewOperationMap[Name]['output'] | Promise<WholeReviewOperationMap[Name]['output']>)(input));
  }

  /** 返稿续审 (#1912) under the same permissions, ledger and export answer as the delivery it follows. */
  runReturned<Name extends ReturnedReviewCall>(operation: Name, input: ReturnedReviewOperationMap[Name]['input'], policy: LaunchPolicyProjection): Promise<ReturnedReviewOperationMap[Name]['output']> {
    return this.#owned(policy.externalExport.currentExportEffectAvailable, () => this.#returned.run(operation, input, policy));
  }
  launchReturned(input: LaunchContinuationInput, policy: LaunchPolicyProjection, startWhen: 'now' | 'when-online'): Promise<ReturnType<ReturnedReview['launch']>> {
    return this.#owned(policy.externalExport.currentExportEffectAvailable, () => this.#returned.launch(input, policy, startWhen));
  }

  async #owned<Output>(exportAvailable: boolean, operation: () => Output | Promise<Output>): Promise<Output> {
    this.#exportAvailable = exportAvailable;
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ReviewLedgerError || error instanceof EditorialContentError || error instanceof BoundedStoreError ||
        error instanceof AnalysisError || error instanceof ExportLedgerError) throw new StoreError(error.code, error.message);
      throw error;
    }
  }

  /**
   * A Review Run's drive ended, in whatever state: its ledger takes what the records say now. Nothing of the Run depends on it, so a
   * refusal is named by its code alone and the next {@link WholeReviewOperationMap.syncReviewLedger} meets and reports the same one.
   */
  followEnded(reviewRunId: string): void {
    try {
      const run = this.#db.prepare('SELECT book_id FROM review_runs WHERE review_run_id = ?').get(reviewRunId);
      if (run !== undefined) this.#ledgers.follow(String(run.book_id), reviewRunId);
    } catch (error) {
      process.stderr.write(`AI7_REVIEW_LEDGER_FOLLOW/${error instanceof Error && 'code' in error ? String(error.code) : 'FAILED'}\n`);
    }
  }

  readonly #operations: { readonly [Name in WholeReviewOperation]: (input: WholeReviewOperationMap[Name]['input']) =>
    WholeReviewOperationMap[Name]['output'] | Promise<WholeReviewOperationMap[Name]['output']> } = {
    offerComprehensiveReview: ({ bookId, ...input }) => { this.#book(bookId); return comprehensiveReviewLaunch(this.#db, bookId, input); },

    inspectReviewLedger: ({ bookId, reviewRunId, revision }) => {
      this.#book(bookId);
      const newest = reviewRunId !== null ? null : this.#db.prepare(`SELECT l.ledger_id FROM review_ledgers l JOIN review_runs r ON r.review_run_id = l.primary_review_run_id
        WHERE l.book_id = ? ORDER BY r.ordinal DESC LIMIT 1`).get(bookId);
      if (reviewRunId === null && newest === undefined) return null;
      const ledgerId = reviewRunId === null ? String(newest!.ledger_id) : this.#ledgers.find(bookId, this.#revisionOf(bookId, reviewRunId), reviewRunId)?.ledgerId ?? null;
      if (ledgerId !== null) return { ledger: this.#ledgers.read(bookId, ledgerId, revision ?? undefined), history: this.#ledgers.history(bookId, ledgerId) };
      requireStore(revision === null, 'REVIEW_LEDGER_NOT_FOUND', '这次审阅还没有底账，没有可以查看的修订。');
      return { ledger: this.#ledgers.project(bookId, reviewRunId!), history: [] };
    },
    syncReviewLedger: ({ bookId, reviewRunId }) => { this.#revisionOf(bookId, reviewRunId); return this.#ledgers.follow(bookId, reviewRunId); },
    attachReviewLedgerRun: (input) => this.#ledgers.attachRun(input),
    decideReviewLedger: (input) => this.#ledgers.decide(input),

    inspectDelivery: (scope) => {
      // Preparing a delivery begins here, so it begins on what the checks and their sources say now; every later step names a revision.
      requireStore(this.#allowed(scope), 'DELIVERY_NOT_ALLOWED', '当前权限不足，请检查本书的权限后重试。');
      this.#ledgers.follow(scope.bookId, scope.runId);
      return this.#drafts.inspectDelivery(scope);
    },
    readDeliveryDraft: (key) => this.#drafts.readDeliveryDraft(key),
    changeDeliveryDraft: (input) => this.#drafts.changeDeliveryDraft(input),
    previewAuthorOutline: (ref) => this.#drafts.previewAuthorOutline(ref),
    recordAuthorDelivery: (input) => this.#drafts.recordAuthorDelivery(input),
    exportAuthorOutline: ({ destination, ...input }) => this.#drafts.exportAuthorOutline(input, destination),

    inspectEditorialContent: ({ bookId }) => { if (bookId !== null) this.#book(bookId); return this.#content.inspect(bookId); },
    chooseEditorialContent: (choice) => { if (choice.bookId !== null) this.#book(choice.bookId); return this.#content.choose(choice); },

    previewLightEdit: (target) => {
      this.#lightEdit = null;
      const scope = this.#lightEditScope(target), grant = randomUUID();
      const view = openLightEditService(this.#host.stores, scope, {
        applyAuthority: (db, asked, finding) =>
          lightEditKey(asked) === lightEditKey(scope) ? manuscriptWriteAuthority(db, this.#host.lifetimeId, grant, scope, finding.blockId) : null,
        // The same connection throughout: the preview reads the original before its transaction, and every check inside one looks again.
        protections: lightEditProtections,
      });
      this.#lightEdit = { key: lightEditKey(scope), view };
      return view.preview();
    },
    prepareLightEdit: ({ previewId, selectedIds, ...target }) => {
      const { view, scope } = this.#previewed(target);
      return view.prepare({ previewId, selectedIds }, scope);
    },
    confirmLightEdit: ({ confirmationId, ...target }) => {
      const { view, scope } = this.#previewed(target);
      // One confirmation, whatever becomes of it: the receipt lookup answers a lost reply, never a second write.
      this.#lightEdit = null;
      return view.confirm(confirmationId, scope);
    },
  };

  /** The exact scope comes from the persisted ledger; a window that shows another manuscript or branch proofreads nothing. */
  #lightEditScope({ bookId, reviewRunId, manuscriptId, branchId }: LightEditTarget): LightEditScope {
    const standing = this.#ledgers.find(bookId, this.#revisionOf(bookId, reviewRunId), reviewRunId);
    requireStore(standing !== null, 'LIGHT_EDIT_SOURCE', '请先打开这次全面审阅的底账。');
    const { key } = this.#ledgers.read(bookId, standing.ledgerId);
    requireStore(key.manuscriptId === manuscriptId && key.branchId === branchId, 'LIGHT_EDIT_SOURCE', '这次审阅不属于当前打开的稿件。');
    return { bookId: key.bookId, manuscriptId: key.manuscriptId, branchId: key.branchId, revisionId: key.manuscriptRevisionId, reviewRunId: key.primaryReviewRunId };
  }
  /** The view opened for exactly this Book, revision and review, with the scope read from their ledger again. */
  #previewed(target: LightEditTarget): { view: LightEditService; scope: LightEditScope } {
    const scope = this.#lightEditScope(target);
    requireStore(this.#lightEdit?.key === lightEditKey(scope), 'LIGHT_EDIT_PREVIEW', '请重新预览后再选择。');
    return { view: this.#lightEdit.view, scope };
  }

  #book(bookId: string): void {
    requireStore(this.#db.prepare('SELECT 1 FROM books WHERE book_id = ?').get(bookId) !== undefined, 'BOOK_NOT_FOUND', '图书不存在。');
  }

  #revisionOf(bookId: string, reviewRunId: string): string {
    const row = this.#db.prepare('SELECT manuscript_revision_id FROM review_runs WHERE review_run_id = ? AND book_id = ?').get(reviewRunId, bookId);
    requireStore(row !== undefined, 'REVIEW_RUN_NOT_FOUND', '这本书没有这次审阅。');
    return String(row.manuscript_revision_id);
  }

  /** The delivery is of one started review of this Book's own primary Manuscript at that exact revision, or there is none. */
  #allowed({ bookId, revisionId, runId }: DeliveryScope): boolean {
    return this.#db.prepare(`SELECT 1 FROM review_runs r JOIN manuscripts m ON m.manuscript_id = r.manuscript_id AND m.book_id = r.book_id AND m.role = 'primary'
      JOIN review_run_authorizations a ON a.review_run_id = r.review_run_id
      WHERE r.review_run_id = ? AND r.book_id = ? AND r.manuscript_revision_id = ?`).get(runId, bookId, revisionId) !== undefined;
  }
}

const lightEditKey = ({ bookId, manuscriptId, branchId, reviewRunId, revisionId }: LightEditScope): string => JSON.stringify([bookId, manuscriptId, branchId, reviewRunId, revisionId]);
