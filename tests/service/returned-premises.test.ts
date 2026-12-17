import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { graphemeCount } from '../../src/service/analysis/canonical.js';
import { readReturnedPremises } from '../../src/service/returned/premises.js';
import { parseReviewCategoryUnitMessageHeader, parseReviewCrossChapterMessage, REVIEW_CROSS_CHAPTER_RESULT_SCHEMA } from '../../src/service/review/review-category-contract.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { driveLaunchedReviewRun, ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { setLibraryDecision } from '../support/library-materials.js';
import { answered, CHAPTERS, importReadThroughBook, readThroughAnswer, RETURN_LINE, SPARE_KEY_LINE, WINDOW_CANDIDATES } from '../support/read-through-book.js';
import { ledgerDatabase } from '../support/review-ledger.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

let roots: ServiceTestRoots;
let close: () => Promise<void>;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-returned-premises-'); });
afterEach(async () => { await close(); await roots.dispose(); });

async function review(answer: CapturedOrdinaryAnswer = readThroughAnswer, material = false, category = 'read-through') {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot), governor = new ModelRequestGovernor();
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const db = ledgerDatabase(roots), ledgers = new ReviewLedgers(db);
  close = async () => {
    db.close();
    const stopped = driver.dispose();
    await capture.owner.dispose(); await stopped;
    governor.close(); await governor.whenIdle(); store.close();
  };
  const book = await importReadThroughBook(store, roots.inputRoot);
  const { bookId, manuscriptId, branchId } = book;
  const materialIds: string[] = [];
  if (material) {
    const path = join(roots.inputRoot, 'reference.txt');
    writeFileSync(path, '合成背景资料，记录本书所用虚构地名。');
    const { previewId } = await store.previewLibraryMaterial(path);
    const { materialId } = await store.addLibraryMaterial({ previewId, title: '合成地名', kind: 'document' });
    allow(store, bookId, materialId);
    store.startMaterialIndexing(); await store.settleMaterialIndexing();
    materialIds.push(materialId);
  }
  const launch = () => store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: [category],
    scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, ...(material ? { materialIds } : {}) }, capture.policy);
  const launched = launch();
  const { ledgerId } = ledgers.open(bookId, launched.projection.run!.reviewRunId);
  await driveLaunchedReviewRun(driver, launched);
  ledgers.follow(bookId, launched.projection.run!.reviewRunId);
  const read = () => ledgers.read(bookId, ledgerId);
  const change = (blockId: string, insertText: string) => {
    const window = store.getManuscriptWindowAt(manuscriptId, branchId, { kind: 'block', blockId });
    const block = window.blocks.find((entry) => entry.blockId === blockId)!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: window.revisionId, blockId,
      windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence,
      fromGrapheme: 0, toGrapheme: graphemeCount(block.text), insertText });
  };
  const result = () => readReturnedPremises(db, { bookId, ledgerId });
  const supplement = async () => {
    const next = launch();
    await driveLaunchedReviewRun(driver, next);
    ledgers.follow(bookId, next.projection.run!.reviewRunId);
  };
  return { store, db, ledgers, bookId, ledgerId, read, change, result, materialIds, supplement };
}

function allow(store: EditorialStore, bookId: string, materialId: string) {
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId } } });
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'eligibility', choice: 'book', reason: null } });
}

it('asks to review the chapter-one decision when its chapter-five counterexample disappears and keeps its history', async () => {
  const { bookId, ledgerId, ledgers, read, change, result } = await review();
  const before = read(), key = before.judgments.find((judgment) => judgment.claim.startsWith('钥匙'))!;
  const subject = { kind: 'member', id: key.memberIds[0]! } as const;
  ledgers.decide({ bookId, ledgerId, expectedRevision: before.revision, clientCommandId: randomUUID(), subject, choice: 'keep-here', note: null });
  const remote = key.counterexample!.anchor!.blockId!, history = ledgers.history(bookId, ledgerId);
  expect(result().items.find((entry) => entry.subject.id === subject.id)?.state).toBe('unchanged');
  change(remote, '');
  const card = read().members.find((member) => member.memberId === subject.id)!;
  expect(card.decision?.choice).toBe('keep-here');
  expect(card.anchor.text).toBe(key.primaryAnchors[0]!.text);
  expect(read().judgments.find((judgment) => judgment.judgmentId === key.judgmentId)!.recheck.some((entry) => entry.cause === 'premise-changed')).toBe(true);
  const after = result(), item = after.items.find((entry) => entry.subject.id === subject.id)!;
  expect(item).toMatchObject({ state: 'review', decision: { choice: 'keep-here' }, judgment: { judgmentId: key.judgmentId, standing: 'downgraded' },
    primary: [{ text: card.anchor.text }],
    changes: [{ cause: 'passage-removed', anchor: { blockId: remote, role: 'counterexample' }, after: { blockId: remote } }] });
  expect(after.affected).toContainEqual(subject);
  expect(after.affected).toContainEqual({ kind: 'judgment', id: key.judgmentId });
  expect(item.changeId).toBeTruthy();
  expect(result()).toEqual(after);
  const reopened = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    expect(readReturnedPremises(reopened, { bookId, ledgerId })).toEqual(after);
    expect(readReturnedPremises(reopened, { bookId, ledgerId, targetRevisionId: before.key.manuscriptRevisionId }).affected).toEqual([]);
    expect(readReturnedPremises(reopened, { bookId, ledgerId, revision: before.revision }).items.find((entry) => entry.subject.id === subject.id)?.decision).toBeNull();
  } finally { reopened.close(); }
  change(remote, SPARE_KEY_LINE);
  expect(result().affected).toEqual([]);
  expect(ledgers.history(bookId, ledgerId)).toEqual(history);
});

it('uses only the paragraph read back for this judgment, even when its ledger premises field is empty', async () => {
  const { read, change, result } = await review();
  const ledger = read(), account = ledger.judgments.find((entry) => entry.claim.startsWith('旧账'))!;
  expect(account.premises).toBeNull();
  const item = () => result().items.find((entry) => entry.subject.id === account.judgmentId)!;
  expect(item().evidence).toMatchObject([{ role: 'checked-block', origin: 'read-back', text: CHAPTERS[2]!.paragraphs[0] }]);
  const far = item().evidence[0]!;
  change(far.blockId, '账房先生没有提过年份。');
  expect(result().affected.map((subject) => subject.id).sort()).toEqual([account.judgmentId, ...account.memberIds].sort());
  const changed = item().changeId;
  const key = ledger.judgments.find((entry) => entry.claim.startsWith('钥匙'))!;
  change(key.counterexample!.anchor!.blockId!, '母亲早年配过一把备用的，母亲早年配过一把备用的。');
  expect(item().changeId).toBe(changed);
  expect(result().items.find((entry) => entry.subject.id === key.judgmentId)!.changes).toMatchObject([{ cause: 'ambiguous' }]);
  change(far.blockId, far.text);
  expect(item().state).toBe('unchanged');
});

it('refuses identical words in another Book and never discloses its passages', async () => {
  const { store, bookId, ledgerId, db } = await review();
  const other = await importReadThroughBook(store, roots.inputRoot, '另一本合成书', [...CHAPTERS, { title: '附录', paragraphs: ['其他资料。'] }]);
  const targetRevisionId = store.getManuscriptWindow(other.manuscriptId, other.branchId, null).revisionId;
  expect(() => readReturnedPremises(db, { bookId: other.bookId, ledgerId })).toThrow(expect.objectContaining({ code: 'REVIEW_LEDGER_NOT_FOUND' }));
  const refused = readReturnedPremises(db, { bookId, ledgerId, targetRevisionId });
  expect(refused.items.every((item) => item.state === 'review' && item.changes[0]?.cause === 'scope-unknown')).toBe(true);
  expect(refused.items.flatMap((item) => item.changes.flatMap((change) => change.after ?? []))).toEqual([]);
});

it('checks a material on each read of a historical decision, including withdrawal and recovery', async () => {
  const { db, bookId, ledgerId, store, read, ledgers, materialIds } = await review(readThroughAnswer, true);
  const materialId = materialIds[0]!, key = read().judgments.find((entry) => entry.claim.startsWith('钥匙'))!;
  const subject = { kind: 'judgment', id: key.judgmentId } as const;
  const { revision } = ledgers.decide({ bookId, ledgerId, subject, clientCommandId: randomUUID(), expectedRevision: read().revision, choice: 'accept', note: null });
  const item = () => readReturnedPremises(db, { bookId, ledgerId, revision }).items.find((entry) => entry.subject.id === subject.id)!;
  expect(item().state).toBe('unchanged');
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'not-used' } });
  ledgers.refresh({ bookId, ledgerId, expectedRevision: revision });
  expect(item()).toMatchObject({ state: 'review', decision: { choice: 'accept' },
    changes: [{ cause: 'source-withdrawn', source: { id: materialId }, recovery: expect.stringContaining('恢复') }] });
  allow(store, bookId, materialId);
  expect(item()).toMatchObject({ state: 'unchanged', decision: { choice: 'accept' } });
});

it('leaves an old judgment without premises unrecorded even when a search hit and the model supply the right words', async () => {
  const { read, result } = await review((request, message, results = []) => {
    if (results.length !== 3) return readThroughAnswer(request, message, results);
    const leads = results.flatMap((value) => JSON.parse(value) as { lead: string; blockId: string }[]);
    const back = leads.find((hit) => RETURN_LINE.startsWith(hit.lead.slice(0, 8)))!.blockId;
    return answered({ schema: 'ai7.read-through.check-result/1', added: [], judgments: [{ ref: 'J2', outcome: 'withdraw',
      checkedBlocks: [back], counter: { statement: '后文有交代', blockId: back, quote: '十二岁那年在省城住过两年' } }] });
  });
  const id = read().judgments.find((entry) => entry.claim.startsWith('她从未出镇'))!.judgmentId;
  expect(result().items.find((entry) => entry.subject.id === id)).toMatchObject({
    state: 'unrecorded', evidence: [], changes: [{ detail: '未记录依据' }], changeId: null });
});

it('retains an additional K03 counterexample beyond the single one displayed in the review ledger', async () => {
  const { read, change, result } = await review((request, message, results = []) => {
    if (request.stage === 'units' && request.unitOrdinal === 1) return answered({ schema: 'ai7.read-through.window-result/1',
      unitOrdinal: 1, ledger: [], candidates: [{ ...WINDOW_CANDIDATES[1]![0], about: 'reveal', risk: '铺垫不足。' }] });
    const response = readThroughAnswer(request, message, results);
    if (results.length !== 6 || response?.kind !== 'unit-result') return response;
    const check = JSON.parse(response.text) as { judgments: { checkedBlocks: string[]; reveal?: unknown }[] };
    const other = check.judgments[2]!.checkedBlocks[0]!;
    check.judgments[1]!.reveal = { smallestChange: '提前铺垫。', counterexamples: ['restricted-viewpoint', 'misdirection', 'delayed-revelation']
      .map((kind) => ({ kind, result: 'answered', reason: '另一章已说明。', blockId: other, quote: '这一年是民国二十年' })) };
    return answered(check);
  });
  const key = read().judgments.find((entry) => entry.claim.startsWith('钥匙'))!;
  const item = () => result().items.find((entry) => entry.subject.id === key.judgmentId)!;
  const extra = item().evidence.find((entry) => entry.role === 'counterexample' && entry.blockId !== key.counterexample!.anchor!.blockId)!;
  expect(extra.text).toBe('这一年是民国二十年');
  change(extra.blockId, '没有记载。');
  expect(item().changes).toMatchObject([{ cause: 'passage-removed', anchor: extra }]);
});

it('keeps the actual check behind a decision when a supplementary reading reuses its judgment key', async () => {
  let later = false;
  const { read, change, result, supplement, ledgers, bookId, ledgerId } = await review((request, message, results = []) => {
    const response = readThroughAnswer(request, message, results);
    if (!later || results.length !== 6 || response?.kind !== 'unit-result') return response;
    const check = JSON.parse(response.text) as { judgments: { checkedBlocks: string[] }[] };
    check.judgments[2]!.checkedBlocks = check.judgments[1]!.checkedBlocks;
    return answered(check);
  });
  const old = read(), account = old.judgments.find((entry) => entry.claim.startsWith('旧账'))!;
  const subject = { kind: 'judgment', id: account.judgmentId } as const;
  ledgers.decide({ bookId, ledgerId, subject, clientCommandId: randomUUID(), expectedRevision: old.revision, choice: 'keep-here', note: null });
  const item = () => result().items.find((entry) => entry.subject.id === subject.id)!;
  const evidence = item().evidence;
  later = true;
  await supplement();
  expect(item()).toMatchObject({ evidence, state: 'review', changes: [{ cause: 'judgment-revised' }] });
  change(evidence[0]!.blockId, '这一年没有记录。');
  expect(item().changes.map((entry) => entry.cause)).toEqual(['passage-removed', 'judgment-revised']);
  expect(item().decision?.choice).toBe('keep-here');
});

it('recovers the exact cross-chapter evidence behind a card whose ledger kept only related paragraph IDs', async () => {
  const { read, change, result } = await review((request, message, results) => {
    const header = parseReviewCategoryUnitMessageHeader(message), cross = parseReviewCrossChapterMessage(message);
    if (header) {
      const quote = header.ordinal === 1 ? '钥匙只有一把' : header.ordinal === 5 ? '母亲早年配过一把备用的' : null;
      return answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal, findings: quote === null ? [] :
        [{ quote, blockOrdinal: header.ordinal === 1 ? 4 : 3, severity: 'should', note: '核对钥匙数量。', clauseId: 'plot-consistency/1' }] });
    }
    if (!cross) return readThroughAnswer(request, message, results);
    return answered({ schema: REVIEW_CROSS_CHAPTER_RESULT_SCHEMA, findings: [{ anchorRef: cross.evidence[0]!.ref,
      evidenceRefs: cross.evidence.map((entry) => entry.ref), severity: 'should', note: '后文提到了备用钥匙。', clauseId: 'plot-consistency/1' }] });
  }, false, 'plot-consistency');
  const member = read().members.find((entry) => entry.relatedBlockIds.length > 0)!;
  const item = () => result().items.find((entry) => entry.subject.id === member.memberId)!;
  expect(item().evidence).toMatchObject([{ blockId: member.relatedBlockIds[0], text: '母亲早年配过一把备用的' }]);
  change(member.relatedBlockIds[0]!, '母亲未曾提起。');
  expect(item().changes).toMatchObject([{ cause: 'passage-removed' }]);
});
