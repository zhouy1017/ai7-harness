import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { sliceGraphemes } from '../../src/service/analysis/factual-review-contract.js';
import { verifyAuthorOutline } from '../../src/service/author-outline.js';
import { DeliveryDrafts, deliveryLedgerReader } from '../../src/service/delivery-drafts.js';
import { EditorialContentService } from '../../src/service/editorial-content/service.js';
import { ManuscriptExportStore } from '../../src/service/manuscript-export.js';
import { pinnedEditorialContent } from '../../src/service/review/read-through-content.js';
import { READ_THROUGH_CHECK_RESULT_SCHEMA, READ_THROUGH_WINDOW_RESULT_SCHEMA } from '../../src/service/review/read-through-contract.js';
import { readThroughReading } from '../../src/service/review/read-through-reading.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { readLedgerRevision, readLedgerRun } from '../../src/service/review/review-ledger-facts.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { DeliveryDraft, DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import type { ReviewLedgerJudgmentInput } from '../../src/shared/protocol/review-ledger.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { answered } from '../support/read-through-book.js';
import { createResearchRunFixture } from '../support/research-run-fixture.js';
import { LedgerSession, ledgerDatabase } from '../support/review-ledger.js';
import { sample1Seed, type Sample1Seed } from '../support/sample1-seed.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

const seeded = sample1Seed({ title: '作者提纲' });
const fixture = 'sample1-review-cross-chapter-authored';
let roots: ServiceTestRoots;
let book: Sample1Seed['book'];
let db: DatabaseSync;

beforeEach(async () => {
  const seed = await seeded();
  roots = await createSeededServiceTestRoots('ai7-delivery-ledger-');
  seed.place(roots.dataRoot);
  book = seed.book;
});
afterEach(async () => {
  if (db?.isOpen) db.close();
  await roots?.dispose();
});

function delivery(ledgers: ReviewLedgers) {
  return new DeliveryDrafts(db, {
    dataRoot: roots.dataRoot, allowed: () => true, readLedger: deliveryLedgerReader(ledgers),
    manuscriptExport: new ManuscriptExportStore(db, {
      dataRoot: roots.dataRoot, readObject: vi.fn(), checkpointOwner: {
        createManuscriptCheckpointWork: vi.fn(), advanceManuscriptCheckpointWork: vi.fn(),
        finalizeManuscriptCheckpointWork: vi.fn(), cancelManuscriptCheckpointWork: vi.fn(),
      },
    }),
  });
}

it('reads only a saved ledger of this book, manuscript revision and primary Run, refusing a changed manuscript', async () => {
  const session = await LedgerSession.open(roots, fixture);
  try {
    const { bookId, revisionId } = book;
    const runId = await session.reviewLocally(bookId);
    db = ledgerDatabase(roots);
    const ledgers = new ReviewLedgers(db);
    const read = deliveryLedgerReader(ledgers);
    const scope = { bookId, revisionId, runId };
    expect(ledgers.project(bookId, runId).revision).toBe(0);
    expect(read(scope)).toBeNull();
    expect(ledgers.find(bookId, revisionId, runId)).toBeNull();
    const saved = ledgers.open(bookId, runId);
    expect(read(scope)?.key.ledgerId).toBe(saved.ledgerId);
    expect(delivery(ledgers).inspectDelivery(scope).contentGaps).toMatchObject([{ groupId: 'K05', code: 'DEPENDENCY_MISSING' }]);
    for (const wrong of [{ bookId: randomUUID() }, { revisionId: randomUUID() }, { runId: randomUUID() }]) {
      expect(read({ ...scope, ...wrong })).toBeNull();
    }
    expect(() => read({ ...scope, runId: '' })).toThrow(expect.objectContaining({ code: 'DELIVERY_SCOPE_MISMATCH' }));
    session.append(book, 10, '（改）');
    expect(() => read(scope)).toThrow(expect.objectContaining({ code: 'DELIVERY_MANUSCRIPT_STALE' }));
  } finally { await session.close(); }
});

async function readThrough(bookId: string, beforeLaunch?: () => void) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const governor = new ModelRequestGovernor();
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, request =>
    request.stage === 'units' ? answered({ schema: READ_THROUGH_WINDOW_RESULT_SCHEMA, unitOrdinal: request.unitOrdinal, ledger: [], candidates: [] })
      : request.stage === 'cross-unit-reduction' ? answered({ schema: READ_THROUGH_CHECK_RESULT_SCHEMA, judgments: [], added: [] })
        : { kind: 'adapter-failure', code: 'CAPTURED_OTHER_STEP', message: '非通读任务', status: 400 });
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  try {
    beforeLaunch?.();
    const { reviewRunId } = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: ['read-through'],
      scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, capture.policy).projection.run!;
    await driver.drive(reviewRunId);
    capture.assertMatched();
    return reviewRunId;
  } finally {
    await driver.dispose();
    await capture.owner.dispose();
    store.close();
    governor.close();
    await governor.whenIdle();
  }
}

const k05 = { groupId: 'K05', version: 1, ruleId: null, reason: '检查交付' } as const;

it('preserves a K05 gap from the original review even if enabled before delivery begins', async () => {
  const { bookId, revisionId } = book;
  const runId = await readThrough(bookId, () => {
    db = ledgerDatabase(roots);
    new EditorialContentService(db).choose({ ...k05, bookId, action: 'disable', expectedSequence: 0 });
  });
  const content = new EditorialContentService(db);
  const pin = pinnedEditorialContent(db, bookId, runId, revisionId)!;
  expect(pin.gaps).toMatchObject([{ groupId: 'K05', code: 'DISABLED' }]);
  content.choose({ ...k05, bookId, action: 'enable', expectedSequence: content.inspect(bookId).sequence });
  expect(content.freeze(bookId).gaps).toEqual([]);
  const ledgers = new ReviewLedgers(db, { readThrough: readThroughReading });
  ledgers.open(bookId, runId);
  const drafts = delivery(ledgers);
  const scope = { bookId, runId, revisionId };
  expect(drafts.inspectDelivery(scope).contentGaps).toEqual(pin.gaps);
  expect(() => drafts.readDeliveryDraft({ ...scope, view: 'outline', audience: 'author' }))
    .toThrow(expect.objectContaining({ code: 'EDITORIAL_CONTENT_UNAVAILABLE', gaps: pin.gaps }));
});

// The same offline scans and socket-free factual fixture as the ledger's own complete-review case.
async function scans(bookId: string) {
  const session = await LedgerSession.open(roots, fixture);
  let runId: string, local: string;
  try {
    runId = await session.review(bookId, ['typos-and-usage', 'style-and-format', 'plot-consistency']);
    local = await session.reviewLocally(bookId);
  } finally { await session.close(); }
  const governor = new ModelRequestGovernor();
  const { store, policy, owner } = await createResearchRunFixture(roots, governor);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  try {
    const categoryId = 'factual-review';
    const whole = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
    let work = store.createReviewRunPreparationWork(bookId, [categoryId], whole, policy);
    while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
    const run = work.projection!.run!;
    store.authorizeReviewRun(bookId, run.reviewRunId, [{ categoryId, planEnvelopeDigest: run.categories[0]!.planEnvelopeDigest! }]);
    await driver.drive(run.reviewRunId);
    return { runId, supplements: [local, run.reviewRunId] };
  } finally {
    await driver.dispose();
    await owner.dispose();
    store.close();
    governor.close();
    await governor.whenIdle();
  }
}

const ref = ({ key, ledgerRevision, version }: DeliveryDraft) => ({ key, ledgerRevision, version });
const id = 'judgment:discussion';
const question = '是否考虑换个叙述顺序？';
const privateClaim = '这项内部意见需要编辑再次复核';

async function prepareOutline() {
  const { bookId, revisionId } = book;
  const runId = await readThrough(bookId);
  const scansDone = await scans(bookId);
  const key: DeliveryKey = { bookId, revisionId, runId, view: 'outline', audience: 'author' };
  db = ledgerDatabase(roots);
  const pin = pinnedEditorialContent(db, bookId, runId, revisionId)!;
  expect(pin.groups.some(group => group.groupId === 'K05')).toBe(true);
  expect(readThroughReading(db, bookId, runId, revisionId)?.state).toBe('completed');
  const { blocks } = readLedgerRevision(db, readLedgerRun(db, bookId, runId));
  const passage = blocks.find(block => block.position === 10)!;
  const judgment: ReviewLedgerJudgmentInput = {
    judgmentKey: 'discussion', standing: 'standing', standingReason: null, claim: privateClaim, severity: 'must',
    primaryAnchors: [{ blockId: passage.blockId, fromGrapheme: 0, toGrapheme: 2 }], findings: [],
    premises: [{ statement: '材料依据', anchor: null, source: { kind: 'library-material', id: 'reference' } }],
    counterexample: null, risk: '内部风险', outwardWording: question,
  };
  const facts = { judgments: [judgment], withdrawn: false };
  const ledgers = new ReviewLedgers(db, {
    // Keep the real reading and its coverage. Only the judgment and material availability vary between refreshes.
    readThrough: (...args) => {
      const reading = readThroughReading(...args);
      return reading && { ...reading, judgments: facts.judgments };
    },
    sources: { refusal: (book, source) => book === bookId && source.id === 'reference' && facts.withdrawn ? { detail: '材料已停用', recovery: '请改用其他材料。' } : null },
  });
  const { ledgerId } = ledgers.open(bookId, runId);
  const target = () => ({ bookId, ledgerId, expectedRevision: ledgers.find(bookId, revisionId, runId)!.revision });
  for (const reviewRunId of [scansDone.runId, ...scansDone.supplements]) ledgers.attachRun({ ...target(), reviewRunId });
  const drafts = delivery(ledgers);
  expect(() => drafts.inspectDelivery({ ...key, runId: scansDone.runId })).toThrow(expect.objectContaining({ code: 'DELIVERY_LEDGER_MISSING' }));
  const initial = drafts.readDeliveryDraft(key);
  expect(initial.template?.templateId).toBe('T-INITIAL-AUTHOR');
  const selected = drafts.changeDeliveryDraft({ ref: ref(initial), change: { kind: 'select', id, selected: true } });
  const titled = drafts.changeDeliveryDraft({ ref: ref(selected), change: { kind: 'edit', id, field: 'topic', text: '顺序' } });
  const quoted = drafts.changeDeliveryDraft({ ref: ref(titled), change: { kind: 'excerpt', memberId: id, include: true } });
  const preview = drafts.previewAuthorOutline(ref(quoted));
  return { key, drafts, ledgers, target, facts, judgment, preview, quote: sliceGraphemes(passage.text, 0, 2) };
}

it('rechecks materials, standing and K05 at export, then writes only the restored wording and verified quotation', async () => {
  const { key, drafts, ledgers, target, facts, judgment, preview, quote } = await prepareOutline();
  const refresh = () => {
    const stale = drafts.readDeliveryDraft(key);
    return drafts.changeDeliveryDraft({ ref: ref(stale), change: { kind: 'refresh', ledgerRevision: stale.status.ledgerRevision,
      choices: stale.comparison.map(({ id, field }) => ({ id, field, use: 'hand' })) } });
  };
  const path = join(roots.inputRoot, '作者提纲.docx');
  facts.withdrawn = true;
  await expect(drafts.exportAuthorOutline(preview, path)).rejects.toMatchObject({ code: 'DELIVERY_MEMBER_BLOCKED' });
  facts.withdrawn = false;
  facts.judgments = [{ ...judgment, standing: 'downgraded', standingReason: '后章有反证' }];
  ledgers.refresh(target());
  await expect(drafts.exportAuthorOutline(preview, path)).rejects.toMatchObject({ code: 'DELIVERY_LEDGER_STALE' });
  const downgraded = refresh();
  expect(() => drafts.previewAuthorOutline(ref(downgraded))).toThrow(expect.objectContaining({ code: 'DELIVERY_MEMBER_BLOCKED' }));
  facts.judgments = [];
  ledgers.refresh(target());
  const withdrawn = refresh();
  expect(() => drafts.previewAuthorOutline(ref(withdrawn))).toThrow(expect.objectContaining({ code: 'DELIVERY_MEMBER_BLOCKED' }));
  facts.judgments = [judgment];
  ledgers.refresh(target());
  const restored = refresh();
  const fresh = drafts.previewAuthorOutline(ref(restored));
  const content = new EditorialContentService(db);
  const group = { ...k05, bookId: key.bookId };
  const off = content.choose({ ...group, action: 'disable', expectedSequence: content.inspect(key.bookId).sequence });
  await expect(drafts.exportAuthorOutline(fresh, path)).rejects.toMatchObject({
    code: 'EDITORIAL_CONTENT_UNAVAILABLE', gaps: [{ groupId: 'K05', code: 'DISABLED' }],
  });
  expect(drafts.readDeliveryDraft(key).exports).toHaveLength(0);
  expect(await readdir(roots.inputRoot)).not.toContain('作者提纲.docx');
  const enabled = content.choose({ ...group, action: 'enable', expectedSequence: off.sequence });
  expect((await drafts.exportAuthorOutline(fresh, path)).outcome).toBe('created');
  const bytes = await readFile(path);
  verifyAuthorOutline(bytes, ['作者讨论提纲', '讨论点：顺序', '想请教的问题：' + question, '原文：' + quote, '位置：第10段']);
  expect(Object.values(unzipSync(bytes)).some(part => strFromU8(part).includes(privateClaim))).toBe(false);
  content.choose({ ...k05, bookId: null, action: 'withdraw', expectedSequence: enabled.sequence });
  const reopened = delivery(ledgers);
  expect(reopened.readDeliveryDraft(key).status.contentGaps).toMatchObject([{ groupId: 'K05', code: 'WITHDRAWN' }]);
  await expect(reopened.exportAuthorOutline(fresh, path)).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_UNAVAILABLE' });
  expect((await readFile(path)).equals(bytes)).toBe(true);
});
