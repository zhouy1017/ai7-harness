import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, vi } from 'vitest';
import { manuscriptWorkbench } from '../../src/renderer/manuscript-workbench.js';
import { workbenchCommands } from '../../src/renderer/workbench/adapters.js';
import { localMemory } from '../../src/renderer/workbench/memory.js';
import { mountWorkbench, type WorkbenchSurface } from '../../src/renderer/workbench/mount.js';
import { rendererErrorCode, rendererErrorMessage } from '../../src/renderer/error-words.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { RendererApi } from '../../src/shared/protocol.js';
import type { DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from './captured-ordinary-transport.js';
import { launchComprehensive } from './comprehensive-review.js';
import { answered, CHAPTERS, importReadThroughBook, readThroughAnswer } from './read-through-book.js';
import { reimportVersion } from './reimport-version.js';
import { answered as replyToWord, partsOf } from './returned-threads.js';
import { askReturned } from './returned-review.js';
import { settled } from './review-workbench.js';
import type { MiniElement } from './mini-dom.js';
import { LOCAL_CHECK } from './review-ledger.js';
import { writeSyntheticDocx } from './synthetic-docx.js';
import { createServiceTestRoots } from './temp-data-root.js';

// Same synthetic five chapters and offline transport as the continuation. Both ledgers must pass the actual delivery checks.
const answer: CapturedOrdinaryAnswer = (request, message, tools) => {
  if (message.includes('ai7.editorial-review.cross-chapter-input/1')) return answered({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
  const header = parseReviewCategoryUnitMessageHeader(message), unitOrdinal = request.unitOrdinal;
  if (request.stage !== 'units' || header?.categoryId === 'read-through' && unitOrdinal !== 4) return readThroughAnswer(request, message, tools);
  if (!header) return answered({ schema: 'ai7.factual-review.unit-result/2', unitOrdinal, assertions: [], corrections: [] });
  return header.categoryId === 'read-through' ? answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], candidates: [] })
    : answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal, findings: [] });
};

export async function returnedBook() {
  const roots = await createServiceTestRoots('ai7-returned-workspace-');
  const governor = new ModelRequestGovernor();
  async function open() {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer);
    const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
    return { store, driver, capture, async close() {
      const stopped = driver.dispose();
      await capture.owner.dispose();
      await stopped;
      store.markCleanShutdown();
      store.close();
    } };
  }
  let current = await open();
  const destination = join(roots.inputRoot, '给作者.docx');
  const response = join(roots.inputRoot, '收到的回复.docx');
  async function answerFile() {
    const file = await readFile(destination);
    const parts = Object.values(partsOf(file)).join('');
    expect(parts).toContain('旧账的去向');
    expect(parts).not.toContain('不得外发的内部决定');
    await writeFile(response, replyToWord(file, [{ at: 0, body: '我希望保留这段。' }]));
  }
  async function close() {
    await current.close();
    governor.close();
    await governor.whenIdle();
    await roots.dispose();
  }
  async function firstRound() {
    const { store, driver, capture } = current;
    const available = capture.policy.externalExport.currentExportEffectAvailable;
    store.saveSearchBackendCredential('search-tinyfish', null, 'ready');
    store.selectSearchBackend('search-tinyfish');
    const { bookId, manuscriptId, branchId } = await importReadThroughBook(store, roots.inputRoot);
    const { reviewRunId } = await launchComprehensive(store, capture.policy, bookId, LOCAL_CHECK);
    await driver.drive(reviewRunId);
    const { ledger } = (await store.wholeReview('inspectReviewLedger', { bookId, reviewRunId, revision: null }, false))!;
    const judgment = ledger.judgments.find(j => j.claim.startsWith('旧账'))!;
    await store.wholeReview('decideReviewLedger', { bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.revision,
      clientCommandId: randomUUID(), subject: { kind: 'judgment', id: judgment.judgmentId }, choice: 'accept', note: '不得外发的内部决定' }, false);
    const scope = { bookId, revisionId: ledger.key.manuscriptRevisionId, runId: reviewRunId };
    const key: DeliveryKey = { ...scope, audience: 'author', view: 'outline' };
    let draft = await store.wholeReview('readDeliveryDraft', key, available);
    const point = draft.points.find(p => p.members.some(m => m.id === 'judgment:' + judgment.judgmentKey))!;
    function ref() { return { key, version: draft.version, ledgerRevision: draft.ledgerRevision }; }
    if (!point.selected) draft = await store.wholeReview('changeDeliveryDraft', { ref: ref(), change: { kind: 'select', id: point.id, selected: true } }, available);
    for (const [field, text] of [['topic', '旧账的去向'], ['question', '欠款后来如何？'], ['request', '请核对交代。']] as const) {
      draft = await store.wholeReview('changeDeliveryDraft', { ref: ref(), change: { kind: 'edit', id: point.id, field, text } }, available);
    }
    return { scope, key, point, ref, seat: { bookId, manuscriptId, branchId } };
  }
  async function reimport(bookId: string) {
    const path = join(roots.inputRoot, '合成返稿.docx');
    const paragraphs = CHAPTERS.flatMap(chapter => [{ text: chapter.title, style: 'Heading1' as const }, ...chapter.paragraphs.map(text => ({ text }))]);
    await writeSyntheticDocx(path, { paragraphs: [...paragraphs, { text: '门被重新锁好。' }] });
    return reimportVersion(current.store, bookId, path, false);
  }
  /** The editor's own typing in the returned manuscript, which stays in the working draft until `save`. */
  function edit({ manuscriptId, branchId }: { manuscriptId: string; branchId: string }, words: string, insertText: string) {
    const { store } = current;
    const view = store.getManuscriptWindow(manuscriptId, branchId, null);
    const block = view.blocks.find(b => b.text.includes(words))!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: view.revisionId, blockId: block.blockId,
      windowStartBlockId: view.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: view.journalSequence,
      fromGrapheme: 0, toGrapheme: 0, insertText });
  }
  async function save({ manuscriptId, branchId }: { manuscriptId: string; branchId: string }) {
    await current.store.saveMilestone(manuscriptId, branchId, '补检后再改', 'stage-archive', null, '');
  }
  function api(bookId: string) {
    const { store, capture } = current;
    const available = capture.policy.externalExport.currentExportEffectAvailable;
    const calls = {
      inspectReviewWorkspace: async input => store.inspectReviewWorkspace(bookId, input?.reviewRunId ?? null),
      inspectBookBrief: async input => store.inspectBookBrief(input),
      offerComprehensiveReview: input => store.wholeReview('offerComprehensiveReview', input, false),
      inspectReviewLedger: input => store.wholeReview('inspectReviewLedger', input, false),
      syncReviewLedger: input => store.wholeReview('syncReviewLedger', input, false),
      inspectDelivery: input => store.wholeReview('inspectDelivery', input, available),
      readDeliveryDraft: input => store.wholeReview('readDeliveryDraft', input, available),
      changeDeliveryDraft: input => store.wholeReview('changeDeliveryDraft', input, available),
      recordAuthorDelivery: input => store.wholeReview('recordAuthorDelivery', input, available),
      inspectReturnedReview: input => askReturned(store, 'inspectReturnedReview', input, capture.policy),
      previewReturnedLink: input => askReturned(store, 'previewReturnedLink', input, capture.policy),
      confirmReturnedLink: input => askReturned(store, 'confirmReturnedLink', input, capture.policy),
      withdrawReturnedLink: input => askReturned(store, 'withdrawReturnedLink', input, capture.policy),
      previewReplyOutline: input => askReturned(store, 'previewReplyOutline', input, capture.policy),
      chooseReplyOutlineExport: input => askReturned(store, 'exportReplyOutline', { ...input, destination }, capture.policy),
      chooseReturnedOutline: input => askReturned(store, 'receiveReturnedOutline', { ...input, path: response }, capture.policy),
      listSentOutlines: input => askReturned(store, 'listSentOutlines', input, capture.policy),
      listReturnedReplies: input => askReturned(store, 'listReturnedReplies', input, capture.policy),
      confirmReturnedReply: input => askReturned(store, 'confirmReturnedReply', input, capture.policy),
      readAgreement: input => askReturned(store, 'readAgreement', input, capture.policy),
      listLockedAgreements: input => askReturned(store, 'listLockedAgreements', input, capture.policy),
      listAgreedPlaces: input => askReturned(store, 'listAgreedPlaces', input, capture.policy),
      recordAgreement: input => askReturned(store, 'recordAgreement', input, capture.policy),
      acknowledgeAgreement: input => askReturned(store, 'acknowledgeAgreement', input, capture.policy),
      openReturnedOutline: input => askReturned(store, 'openReturnedOutline', input, capture.policy),
      confirmReturnedOutline: input => askReturned(store, 'confirmReturnedOutline', input, capture.policy),
      compareReturned: input => askReturned(store, 'compareReturned', input, capture.policy),
      readReturnedPremises: input => askReturned(store, 'readReturnedPremises', input, capture.policy),
      inspectContinuation: input => askReturned(store, 'inspectContinuation', input, capture.policy),
      previewContinuation: input => askReturned(store, 'previewContinuation', input, capture.policy),
      carryContinuation: input => askReturned(store, 'carryContinuation', input, capture.policy),
      launchContinuation: async input => {
        const request = decodeRequest(Buffer.from(JSON.stringify({ id: randomUUID(), op: 'launchContinuation', input })));
        if (request.op !== 'launchContinuation') throw new Error('Unexpected operation');
        const { projection } = await store.launchContinuation(request.input, capture.policy, 'now');
        return projection;
      },
    } satisfies Partial<RendererApi>;
    return calls as RendererApi;
  }
  return { firstRound, reimport, edit, save, answerFile, api, close, get session() { return current; },
    async reopen() { await current.close(); current = await open(); } };
}

/** Real mount, Book commands and delivery part. The host supplies only the column, input readiness and started notification. */
export async function openDesk(api: RendererApi, scope: { bookId: string; manuscriptId: string; branchId: string }) {
  let started = '';
  const binding = manuscriptWorkbench(api);
  const desk: WorkbenchSurface = mountWorkbench({
    scope, commands: workbenchCommands(api, scope.bookId), memory: localMemory(undefined), chooser: document.createElement('div'),
    column: { showWorkbench: () => desk.columnShows('workbench'), hideWorkbench: () => desk.columnShows(null),
      showComments: () => desk.columnShows('comments'), showOutline: () => desk.columnShows('outline') },
    host: { returned: binding.returned, settle: async () => true, jump: vi.fn(), openRun: vi.fn(), openSettings: vi.fn(), reimport: vi.fn(),
      errorCode: rendererErrorCode, errorMessage: rendererErrorMessage, setStatus: vi.fn(), started: id => { started = id; },
      mountDelivery(root, target) {
        const part = binding.mountDelivery(root, target, undefined);
        part.onDelivered(() => void desk.store.readReturns());
        return part;
      } },
  });
  const root = document.createElement('div');
  document.body.append(root);
  root.append(desk.lead, desk.tabs, desk.panel);
  desk.store.setExecution({}, false);
  desk.start();
  await settled();
  const find = (name: string) => root.querySelector<HTMLButtonElement>('[data-returned="' + name + '"]');
  async function press(name: string) {
    const control = find(name) ?? Array.from(root.querySelectorAll('button')).find(el => el.textContent === name);
    expect(control?.disabled, name).toBe(false);
    expect(control?.closest('[hidden]'), name).toBeNull();
    control!.click();
    await settled();
    if (root.querySelector('[aria-busy="true"]')) await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull());
  }
  function type(word: string, value: string) {
    const input = Array.from(root.querySelectorAll('textarea')).find(el => el.dataset.returnedField?.endsWith(':' + word))!;
    input.value = value;
    (input as unknown as MiniElement).dispatchEvent({ type: 'input', bubbles: true });
  }
  return { desk, root, find, press, type, get started() { return started; } };
}
