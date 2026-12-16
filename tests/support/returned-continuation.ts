import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { ContinuationPorts } from '../../src/service/returned/continuation-ports.js';
import { deliveryLedgerReader, type DeliveryEnvironment } from '../../src/service/delivery-drafts.js';
import { installReturnedAgreementSchema, ReturnedAgreements } from '../../src/service/returned/agreement.js';
import { installReturnedThreadsSchema, ReturnedThreads } from '../../src/service/returned/threads.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { schemaHas } from '../../src/service/statement-cache.js';
import type { DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import type { ContinuationKey } from '../../src/shared/protocol/returned-continuation.js';
import { capturedOrdinaryExecution } from './captured-ordinary-transport.js';
import { launchComprehensive } from './comprehensive-review.js';
import { answered, CHAPTERS, importReadThroughBook, readThroughAnswer } from './read-through-book.js';
import { reimportVersion } from './reimport-version.js';
import { ledgerDatabase, LOCAL_CHECK } from './review-ledger.js';
import { writeSyntheticDocx } from './synthetic-docx.js';
import { createServiceTestRoots } from './temp-data-root.js';

/** Only the remote transport and the editor confirmation port are supplied. The delivery needs the real complete ledger. */
export async function continuationSession() {
  const roots = await createServiceTestRoots('ai7-returned-continuation-'), governor = new ModelRequestGovernor();
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const calls: { check: string; unit: number }[] = [];
  const controls = { confirmed: true, allowed: true, fail: '' };
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (request, message, tools) => {
    if (message.includes('ai7.editorial-review.cross-chapter-input/1')) return answered({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
    if (request.stage !== 'units') return readThroughAnswer(request, message, tools);
    const header = parseReviewCategoryUnitMessageHeader(message), unitOrdinal = request.unitOrdinal!, check = header?.categoryId ?? 'factual-review';
    calls.push({ check, unit: unitOrdinal });
    if (controls.fail === check) return { kind: 'adapter-failure', status: 400, code: 'STOP', message: '合成中止' };
    if (check === 'read-through') return unitOrdinal !== 4 ? readThroughAnswer(request, message, tools)
      : answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], candidates: [] });
    return header === null ? answered({ schema: 'ai7.factual-review.unit-result/2', unitOrdinal, assertions: [], corrections: [] })
      : answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal, findings: [] });
  });
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner), policy = capture.policy;
  const db = store.nativeWebSwitchHost(policy).authority;
  if (!schemaHas(db, 'returned_thread_files')) installReturnedThreadsSchema(db);
  if (!schemaHas(db, 'returned_agreement_revisions')) installReturnedAgreementSchema(db);
  const env: DeliveryEnvironment = { dataRoot: roots.dataRoot, readLedger: deliveryLedgerReader(new ReviewLedgers(db)),
    allowed: () => controls.allowed, manuscriptExport: { requireAvailable(available) { if (!available) throw new Error('export disabled'); } } };
  const agreements = new ReturnedAgreements(db, env), threads = new ReturnedThreads(db, env);
  const confirmationId = randomUUID();
  let confirmed: ContinuationKey | undefined;
  const ports: ContinuationPorts = { store, policy, allowed: env.allowed, listLockedAgreements: scope => agreements.listLockedAgreements(scope),
    confirmedReturn: key => controls.confirmed && confirmed && key.exportId === confirmed.exportId ? { ...confirmed, confirmationId, confirmedAt: '2026-12-16' } : null };
  const close = async () => {
    const stopped = driver.dispose(); await capture.owner.dispose(); await stopped;
    store.markCleanShutdown(); store.close(); governor.close(); await governor.whenIdle(); await roots.dispose();
  };

  async function returned(chapters: typeof CHAPTERS = CHAPTERS.map((chapter, i) => i === 4 ? { ...chapter, paragraphs: [...chapter.paragraphs, '门被重新锁好。'] } : chapter), headings = true) {
    store.saveSearchBackendCredential('search-tinyfish', null, 'ready');
    store.selectSearchBackend('search-tinyfish');
    const { bookId } = await importReadThroughBook(store, roots.inputRoot);
    const { reviewRunId } = await launchComprehensive(store, policy, bookId, LOCAL_CHECK);
    await driver.drive(reviewRunId);
    const read = async (runId: string) => (await store.wholeReview('inspectReviewLedger', { bookId, reviewRunId: runId, revision: null }, false))!.ledger;
    const ledger = await read(reviewRunId);
    if (!ledger.complete || !ledger.delivery.deliverable) throw new Error(ledger.delivery.blockers.join(' '));
    const decide = async (prefix: string) => {
      const item = ledger.judgments.find(j => j.claim.startsWith(prefix))!;
      const subject = { kind: 'judgment' as const, id: item.judgmentId };
      await store.wholeReview('decideReviewLedger', { subject, bookId, ledgerId: ledger.key.ledgerId, expectedRevision: (await read(reviewRunId)).revision,
        clientCommandId: randomUUID(), choice: 'accept', note: '合成决定' }, false);
      return { item, subject };
    };
    const account = await decide('旧账'), key = await decide('钥匙');
    const scope = { bookId, runId: reviewRunId, revisionId: ledger.key.manuscriptRevisionId };
    await store.wholeReview('inspectDelivery', scope, true);
    const delivery: DeliveryKey = { ...scope, view: 'outline', audience: 'author' };
    let draft = await store.wholeReview('readDeliveryDraft', delivery, true);
    const point = draft.points.find(p => p.members.some(m => m.id === 'judgment:' + account.item.judgmentKey))!;
    const ref = () => ({ key: delivery, version: draft.version, ledgerRevision: draft.ledgerRevision });
    if (!point.selected) draft = await store.wholeReview('changeDeliveryDraft', { ref: ref(), change: { kind: 'select', id: point.id, selected: true } }, true);
    for (const [field, text] of [['topic', '旧账的去向'], ['question', '欠款后来如何？'], ['request', '请核对交代。']] as const) {
      draft = await store.wholeReview('changeDeliveryDraft', { ref: ref(), change: { kind: 'edit', id: point.id, field, text } }, true);
    }
    const preview = threads.previewReplyOutline(ref());
    const { exportId } = await threads.exportReplyOutline(preview, join(roots.inputRoot, '提纲.docx'));
    await store.wholeReview('recordAuthorDelivery', { key: delivery, exportId }, true);
    const path = join(roots.inputRoot, '返稿.docx');
    await writeSyntheticDocx(path, { paragraphs: chapters.flatMap(({ title, paragraphs }) =>
      [...(headings ? [{ text: title, style: 'Heading1' }] : []), ...paragraphs.map(text => ({ text }))]) });
    const result = await reimportVersion(store, bookId, path, false);
    confirmed = { bookId, exportId, reimportRecordId: result.reimportRecordId, revisionId: result.resultingRevisionId ?? result.previousRevisionId };
    calls.length = 0;
    const thread = threads.listSentOutlines(bookId).find(o => o.exportId === exportId)!.threads!.find(t => t.pointId === point.id)!;
    const lock = () => {
      const ref = { scope, exportId, threadId: thread.threadId }, terms = { appliesTo: '第三章', exceptions: '' };
      agreements.recordAgreement({ ref, action: 'propose', clientCommandId: randomUUID(), expectedRevision: 0, ...terms });
      return agreements.recordAgreement({ ref, action: 'retain', clientCommandId: randomUUID(), expectedRevision: 1, ...terms,
        source: { kind: 'communication', channel: 'phone', date: '2026-12-16', reference: '合成通话记录', words: '这里保留。' } });
    };
    return { input: { ...confirmed, localCheck: LOCAL_CHECK }, scope, account, key, read, lock };
  }
  function reopenLedger(bookId: string, ledgerId: string) {
    const other = ledgerDatabase(roots);
    try { return new ReviewLedgers(other).read(bookId, ledgerId); } finally { other.close(); }
  }
  return { db, store, ports, controls, calls, driver, close, returned, reopenLedger, agreements };
}
