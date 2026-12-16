import { randomUUID } from 'node:crypto';
import { cpSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { graphemeCount } from '../../src/service/analysis/canonical.js';
import { DeliveryDrafts, deliveryLedgerReader, type DeliveryEnvironment } from '../../src/service/delivery-drafts.js';
import { installReturnedAgreementSchema } from '../../src/service/returned/agreement.js';
import { installReturnedThreadsSchema, ReturnedThreads } from '../../src/service/returned/threads.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { schemaHas } from '../../src/service/statement-cache.js';
import { EditorialStore } from '../../src/service/store.js';
import type { DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from './captured-ordinary-transport.js';
import { launchComprehensive } from './comprehensive-review.js';
import { answered, importReadThroughBook, readThroughAnswer } from './read-through-book.js';
import { answered as wordReply, type AuthorReply } from './returned-threads.js';
import { ledgerDatabase, LOCAL_CHECK } from './review-ledger.js';
import { createServiceTestRoots, type ServiceTestRoots } from './temp-data-root.js';

// The first judgement has a remote counterexample. For the second the only checked passage
// is the primary paragraph itself, so #1904 has no independent premise to report.
const review: CapturedOrdinaryAnswer = (request, message, results = []) => {
  const header = parseReviewCategoryUnitMessageHeader(message), { unitOrdinal } = request;
  if (message.includes('ai7.editorial-review.cross-chapter-input/1')) return answered({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
  if (request.stage === 'units') {
    if (!header) return answered({ schema: 'ai7.factual-review.unit-result/2', unitOrdinal, assertions: [], corrections: [] });
    if (header.categoryId !== 'read-through') return answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal, findings: [] });
    if (unitOrdinal === 4) return answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], candidates: [] });
  }
  const result = readThroughAnswer(request, message, results);
  if (results.length !== 6 || result?.kind !== 'unit-result') return result;
  const check = JSON.parse(result.text) as { judgments: { outcome: string; checkedBlocks: string[] }[] };
  check.judgments[1]!.outcome = 'keep';
  const blocks = JSON.parse(results[5]!) as { blockId: string; text: string }[];
  check.judgments[2]!.checkedBlocks = [blocks.find((block) => block.text.includes('十七笔'))!.blockId];
  return answered(check);
};

/** Run the offline review once. Each test opens its own copy of the cleanly closed store. */
export async function reviewSeed(roots: ServiceTestRoots) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const governor = new ModelRequestGovernor();
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, review);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  try {
    store.saveSearchBackendCredential('search-tinyfish', null, 'ready');
    store.selectSearchBackend('search-tinyfish');
    const book = await importReadThroughBook(store, roots.inputRoot);
    const { bookId } = book;
    const { reviewRunId: runId } = await launchComprehensive(store, capture.policy, bookId, LOCAL_CHECK);
    await driver.drive(runId);
    const { ledger } = (await store.wholeReview('inspectReviewLedger', { bookId, reviewRunId: runId, revision: null }, false))!;
    const scope = { bookId, runId, revisionId: ledger.key.manuscriptRevisionId };
    return { dataRoot: roots.dataRoot, book, ledger, scope };
  } finally {
    await driver.dispose();
    await capture.owner.dispose();
    governor.close();
    await governor.whenIdle();
    store.markCleanShutdown();
    store.close();
  }
}

export async function reviewedBook({ dataRoot, book, scope, ledger }: Awaited<ReturnType<typeof reviewSeed>>) {
  const roots = await createServiceTestRoots('ai7-agreement-');
  cpSync(dataRoot, roots.dataRoot, { recursive: true });
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const db = ledgerDatabase(roots);
  const close = async () => {
    if (db.isOpen) db.close();
    store.close();
    await roots.dispose();
  };
  try {
    const { bookId } = scope;
    const key: DeliveryKey = { ...scope, view: 'outline', audience: 'author' };
    const env = (connection: DatabaseSync): DeliveryEnvironment => ({
      dataRoot: roots.dataRoot, allowed: () => true, readLedger: deliveryLedgerReader(new ReviewLedgers(connection)),
      manuscriptExport: { requireAvailable(available) { if (!available) throw new Error('export disabled'); } },
    });
    db.exec('BEGIN');
    if (!schemaHas(db, 'returned_thread_files')) installReturnedThreadsSchema(db);
    if (!schemaHas(db, 'returned_agreement_revisions')) installReturnedAgreementSchema(db);
    db.exec('COMMIT');
    const drafts = new DeliveryDrafts(db, env(db)), threads = new ReturnedThreads(db, env(db));
    let draft = drafts.readDeliveryDraft(key);
    for (const item of ledger.judgments.filter((entry) => entry.standing === 'standing')) {
      const id = 'judgment:' + item.judgmentKey;
      draft = drafts.changeDeliveryDraft({ ref: draft, change: { kind: 'select', id, selected: true } });
      draft = drafts.changeDeliveryDraft({ ref: draft, change: { kind: 'edit', id, field: 'topic', text: '行文安排' } });
      draft = drafts.changeDeliveryDraft({ ref: draft, change: { kind: 'edit', id, field: 'question', text: '是否保留这处写法？' } });
    }
    const send = async (title = '原提议', deliver = true) => {
      const id = draft.points.find((point) => point.selected)!.id;
      draft = drafts.changeDeliveryDraft({ ref: draft, change: { kind: 'edit', id, field: 'topic', text: title } });
      const path = join(roots.inputRoot, randomUUID() + '.docx');
      const { version, ledgerRevision } = draft;
      const { exportId } = await threads.exportReplyOutline(threads.previewReplyOutline({ key, version, ledgerRevision }), path);
      if (deliver) drafts.recordAuthorDelivery({ key, exportId });
      const sent = threads.listSentOutlines(bookId).find((file) => file.exportId === exportId)!;
      const refs = sent.threads!.map(({ threadId }) => ({ scope, exportId, threadId }));
      const receive = async (replies: AuthorReply[]) => {
        const returned = join(roots.inputRoot, randomUUID() + '.docx');
        await writeFile(returned, wordReply(await readFile(path), replies));
        return threads.receive({ bookId, exportId }, returned);
      };
      return { refs, receive, sent };
    };
    const edit = (blockId: string, insertText: string) => {
      const { manuscriptId, branchId } = book;
      const window = store.getManuscriptWindowAt(manuscriptId, branchId, { kind: 'block', blockId });
      const block = window.blocks.find((entry) => entry.blockId === blockId)!;
      store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: window.revisionId, blockId,
        windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence,
        fromGrapheme: 0, toGrapheme: graphemeCount(block.text), insertText });
    };
    return { store, roots, scope, ledger, db, env, send, threads, edit, readDraft: () => drafts.readDeliveryDraft(key), close };
  } catch (error) {
    await close();
    throw error;
  }
}
