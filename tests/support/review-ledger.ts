import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { graphemeCount } from '../../src/service/analysis/canonical.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { loadModelFixture, reviewFixtureContractVersion } from '../../src/service/provider/model-fixture.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { LaunchPolicyProjection, ReviewRunProjection, ReviewRunScopeRequest } from '../../src/shared/protocol.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import { recordMissingCredentialConnection } from './sample1-baseline.js';
import type { ServiceTestRoots } from './temp-data-root.js';

/**
 * Whole reviews of the admitted `sample1` through the product's own store, driver and offline adapter, read by the ledger over a
 * second connection to the same file.
 */
const FIXTURES = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
const WHOLE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
export const LOCAL_CHECK: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
  tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } };

export interface LedgerBook { readonly bookId: string; readonly manuscriptId: string; readonly branchId: string }

export class LedgerSession {
  private constructor(readonly store: EditorialStore, readonly governor: ModelRequestGovernor, readonly owner: BaselineAnalysisExecutionOwner,
    readonly driver: ReviewRunDriver, readonly policy: LaunchPolicyProjection, readonly roots: ServiceTestRoots) {}

  /** `failUnit` answers every attempt of one paragraph group of one check with text that is no result, so that group stays a gap. */
  static async open(roots: ServiceTestRoots, fixtureIdentity: string, failUnit?: (entry: { key: string; text: string }, index: number) => boolean): Promise<LedgerSession> {
    const fixture = await loadModelFixture(FIXTURES, fixtureIdentity);
    const entries = new Map(fixture.entries);
    if (failUnit !== undefined) {
      [...entries].forEach(([key, entry], index) => {
        if ('text' in entry.response && failUnit({ key, text: entry.response.text }, index)) entries.set(key, { ...entry, response: { ...entry.response, text: '{invalid' } });
      });
    }
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, { induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
      induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false,
      baselineAnalysisRoute: { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage, reviewContractVersion: reviewFixtureContractVersion(fixture) } });
    if (store.getModelServiceConnection() === null) recordMissingCredentialConnection(store, '底账测试连接');
    const governor = new ModelRequestGovernor(), policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
    const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy: policy, fixture: { ...fixture, entries }, secretResolver: { resolve: async () => null },
      seriesScopeGuard: (runRecordId) => store.seriesScopeGuard(runRecordId) });
    return new LedgerSession(store, governor, owner, new ReviewRunDriver(store.reviewRunDriveSteps, owner), policy, roots);
  }

  prepare(bookId: string, categoryIds: ReadonlyArray<string>, scope: ReviewRunScopeRequest = WHOLE): ReviewRunProjection {
    let work = this.store.createReviewRunPreparationWork(bookId, categoryIds, scope, this.policy);
    while (!work.done) work = this.store.advanceReviewRunPreparationWork(work.workId!);
    return work.projection!.run!;
  }

  authorize(bookId: string, run: ReviewRunProjection): void {
    this.store.authorizeReviewRun(bookId, run.reviewRunId, run.categories.filter((category) => category.planEnvelopeDigest !== null)
      .map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
  }

  async review(bookId: string, categoryIds: ReadonlyArray<string>, scope: ReviewRunScopeRequest = WHOLE): Promise<string> {
    const run = this.prepare(bookId, categoryIds, scope);
    this.authorize(bookId, run);
    await this.driver.drive(run.reviewRunId);
    return run.reviewRunId;
  }

  /** 确定性检查 of the whole manuscript, as its own Run. */
  async reviewLocally(bookId: string): Promise<string> {
    const run = this.store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'], scope: WHOLE, localCheck: LOCAL_CHECK }, this.policy).projection.run!;
    await this.driver.drive(run.reviewRunId);
    return run.reviewRunId;
  }

  /** The editor types at the end of one paragraph. */
  append(book: LedgerBook, position: number, insertText: string): string {
    const target = this.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).find((entry) => entry.position === position)!;
    const window = this.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: target.blockId });
    const block = window.blocks.find((entry) => entry.blockId === target.blockId)!, end = graphemeCount(target.text);
    this.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId, blockId: block.blockId,
      windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: end, toGrapheme: end, insertText });
    return target.blockId;
  }

  async close(): Promise<void> {
    const stopped = this.driver.dispose();
    await this.owner.dispose();
    await stopped;
    this.governor.close();
    await this.governor.whenIdle();
    this.store.close();
  }
}

/** A second connection to the store's file. */
export function ledgerDatabase(roots: ServiceTestRoots): DatabaseSync {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  return db;
}
