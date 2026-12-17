import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { verifyAuthorOutline } from '../../src/service/author-outline.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import { validWholeReviewInput } from '../../src/service/whole-review-frames.js';
import { EMPTY_BOOK_BRIEF, type BookBriefFields } from '../../src/shared/protocol/book-brief.js';
import type { DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import type { LightEditTarget, WholeReviewOperation, WholeReviewOperationMap } from '../../src/shared/protocol/whole-review.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { CHAPTERS, answered, importReadThroughBook, readThroughAnswer } from '../support/read-through-book.js';
import { launchComprehensive } from '../support/comprehensive-review.js';
import { asEarlierRevision } from '../support/earlier-revision.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 全面审阅 → 底账 → 交付 → 轻改 through EditorialStore alone, as main asks for it (protocol 209). Authored words, an in-process
// model schedule, and one real store that is closed and opened again between steps.
const LISTS = ['桌上放着账本、、算盘和一盏油灯，另有几样旧物还没有收拾好。', '灶边放着木柴、、火钳和一口铁锅，另有几只粗碗还没有洗净。'];
const BOOK = CHAPTERS.map((chapter, at) => at === 2 ? { ...chapter, paragraphs: [...chapter.paragraphs, ...LISTS] } : chapter);
const LOCAL: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false,
  excludedRanges: [], doubledEllipsisBlockIds: [], tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } };
const BRIEF: BookBriefFields = { ...EMPTY_BOOK_BRIEF, genre: '合成乡土小说', period: { background: '民国二十年', scale: 'light' } };

/** Every scan answers with nothing found, and the read-through raises only judgements it can place: a review with no gap left. */
const completeAnswer: CapturedOrdinaryAnswer = (request, message, toolResults) => {
  const header = parseReviewCategoryUnitMessageHeader(message), unitOrdinal = request.unitOrdinal;
  if (message.includes('ai7.editorial-review.cross-chapter-input/1')) return answered({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
  if (request.stage !== 'units' || header?.categoryId === 'read-through' && unitOrdinal !== 4) return readThroughAnswer(request, message, toolResults);
  if (header === null) return answered({ schema: 'ai7.factual-review.unit-result/2', unitOrdinal, assertions: [], corrections: [] });
  return header.categoryId === 'read-through' ? answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], candidates: [] })
    : answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal, findings: [] });
};

type Imported = Awaited<ReturnType<typeof importReadThroughBook>>;
type Controls = Parameters<typeof capturedOrdinaryExecution>[5];
let roots: ServiceTestRoots, governor: ModelRequestGovernor, store: EditorialStore, close: () => Promise<void>;
let capture: ReturnType<typeof capturedOrdinaryExecution>, driver: ReviewRunDriver;
async function open(controls: Controls = {}, answer: CapturedOrdinaryAnswer = readThroughAnswer): Promise<void> {
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer, controls);
  driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const [opened, held, driving] = [store, capture, driver];
  close = async () => { const stopped = driving.dispose(); await held.owner.dispose(); await stopped; opened.markCleanShutdown(); opened.close(); close = async () => undefined; };
}
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-whole-review-'); governor = new ModelRequestGovernor(); await open(); });
afterEach(async () => { await close(); governor.close(); await governor.whenIdle(); await roots.dispose(); });
async function reopen(...how: Parameters<typeof open>): Promise<void> { await close(); await open(...how); }

/** Every request passes the frame check main's caller meets first. */
async function ask<Name extends WholeReviewOperation>(operation: Name, input: WholeReviewOperationMap[Name]['input'], exportAvailable = true): Promise<WholeReviewOperationMap[Name]['output']> {
  expect(validWholeReviewInput(operation, input), operation).toBe(true);
  return store.wholeReview(operation, input, exportAvailable);
}
function file<Value>(work: (db: DatabaseSync) => Value): Value {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  try { return work(db); } finally { db.close(); }
}
const count = (table: string) => file((db) => Number(db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n));
const texts = ({ manuscriptId, branchId }: Imported) => store.getManuscriptWindow(manuscriptId, branchId, null).blocks.map((block) => block.text);

async function launch(book: Imported): Promise<string> {
  return (await launchComprehensive(store, capture.policy, book.bookId, LOCAL)).reviewRunId;
}
async function started(title = '合成长篇', brief: BookBriefFields = BRIEF): Promise<{ book: Imported; reviewRunId: string; target: LightEditTarget }> {
  store.saveSearchBackendCredential('search-tinyfish', store.getSearchBackendConnections().find((entry) => entry.backendId === 'search-tinyfish')?.credentialReference ?? null, 'ready');
  store.selectSearchBackend('search-tinyfish');
  const book = await importReadThroughBook(store, roots.inputRoot, title, BOOK);
  store.updateBookBrief({ bookId: book.bookId, expectedVersion: 0, fields: brief });
  const reviewRunId = await launch(book);
  return { book, reviewRunId, target: { bookId: book.bookId, reviewRunId, manuscriptId: book.manuscriptId, branchId: book.branchId } };
}
const ledgerOf = async (bookId: string, reviewRunId: string | null) => (await ask('inspectReviewLedger', { bookId, reviewRunId, revision: null }))!;

it('keeps the ledger readable while the review runs and brings it up at the end, with one brief and one content version in both tracks', async () => {
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; }), arrived = new Promise<void>((resolve) => { reached = resolve; });
  await reopen({ transportHold: async (request) => { if (request.stage === 'cross-unit-reduction') { reached(); await held; } } });
  const { book, reviewRunId } = await started();
  try {
    const driving = driver.drive(reviewRunId);
    await arrived;
    const first = await ask('syncReviewLedger', { bookId: book.bookId, reviewRunId });
    expect(first).toMatchObject({ outcome: 'recorded', revision: 1 });
    const running = await ledgerOf(book.bookId, reviewRunId);
    expect(running.ledger.complete).toBe(false);
    expect(running.ledger.checks.find((check) => check.checkId === 'read-through')).toMatchObject({ state: 'running' });
    release(); await driving;
  } finally { release(); }
  // Nobody asked again: the end of the drive itself appended what the checks now say.
  const ended = await ledgerOf(book.bookId, null);
  expect(ended.ledger.key.primaryReviewRunId).toBe(reviewRunId);
  expect(ended.history.length).toBeGreaterThan(1);
  expect(ended.ledger.judgments.length).toBeGreaterThan(0);
  expect(ended.ledger.complete).toBe(false);
  expect(await ask('syncReviewLedger', { bookId: book.bookId, reviewRunId })).toMatchObject({ outcome: 'unchanged' });
  // What the scans left undone stands between this review and any delivery.
  const scope = { bookId: book.bookId, revisionId: ended.ledger.key.manuscriptRevisionId, runId: reviewRunId };
  expect((await ask('inspectDelivery', scope)).gaps.length).toBeGreaterThan(0);
  await expect(ask('readDeliveryDraft', { ...scope, view: 'outline', audience: 'author' })).rejects.toMatchObject({ code: 'DELIVERY_GAPS' });
  const systems = capture.wireRequests.map((request) => request.messages.find((message) => message.role === 'system')!.content);
  // The scans and the read-through were sent the same five fields, each in its own words.
  const carried = [...new Set(systems.filter((system) => system.includes('合成乡土小说')))];
  expect(carried.length).toBeGreaterThan(2);
  expect(new Set(carried.map((system) => /『本书编辑简报』[\s\S]*『本书编辑简报结束』/u.exec(system)![0])).size).toBe(1);
  expect(store.inspectBookBrief({ bookId: book.bookId, reviewRunId }).run!.use).toMatchObject({ version: 1 });
});

it('records a decision without touching the manuscript, prepares the author’s outline from it, and refuses other Books and stale revisions', async () => {
  await reopen({}, completeAnswer);
  const { book, reviewRunId } = await started();
  const { bookId } = book;
  await driver.drive(reviewRunId);
  const other = await importReadThroughBook(store, roots.inputRoot, '合成另一部');
  const before = texts(book), marks = count('editorial_marks'), { ledger } = await ledgerOf(bookId, reviewRunId);
  const judgment = ledger.judgments.find((entry) => entry.delivery.eligible && entry.standing === 'standing')!;
  const decide = { bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.revision, clientCommandId: randomUUID(), subject: { kind: 'judgment' as const, id: judgment.judgmentId }, choice: 'accept' as const, note: null };
  await expect(ask('decideReviewLedger', { ...decide, bookId: other.bookId })).rejects.toMatchObject({ code: expect.stringMatching(/^REVIEW_LEDGER_/u) as string });
  expect(await ask('decideReviewLedger', decide)).toMatchObject({ outcome: 'recorded', revision: ledger.revision + 1 });
  expect(await ask('decideReviewLedger', decide)).toMatchObject({ outcome: 'repeated' });
  await expect(ask('decideReviewLedger', { ...decide, clientCommandId: randomUUID() })).rejects.toMatchObject({ code: expect.stringMatching(/^REVIEW_LEDGER_/u) as string });
  expect([texts(book), count('editorial_marks')]).toEqual([before, marks]);

  const key: DeliveryKey = { bookId, revisionId: ledger.key.manuscriptRevisionId, runId: reviewRunId, view: 'outline', audience: 'author' };
  await expect(ask('inspectDelivery', { bookId: other.bookId, revisionId: key.revisionId, runId: reviewRunId })).rejects.toMatchObject({ code: 'DELIVERY_NOT_ALLOWED' });
  const status = await ask('inspectDelivery', { bookId, revisionId: key.revisionId, runId: reviewRunId });
  expect(status).toMatchObject({ current: true, ledgerRevision: ledger.revision + 1 });
  expect(status.gaps).toEqual([]);
  for (const [view, audience] of [['chapter', 'editorial'], ['proof', 'editorial']] as const) expect((await ask('readDeliveryDraft', { ...key, view, audience })).key).toMatchObject({ view, audience });
  let draft = await ask('readDeliveryDraft', key);
  const point = draft.points.find((entry) => entry.members.some((member) => member.id === `judgment:${judgment.judgmentKey}`))!;
  if (!point.selected) draft = await ask('changeDeliveryDraft', { ref: refOf(draft), change: { kind: 'select', id: point.id, selected: true } });
  for (const [field, text] of [['topic', '第三章旧账的去向'], ['question', '那十七笔欠款后来如何？'], ['request', '请确认是否需要补一句交代。']] as const) {
    draft = await ask('changeDeliveryDraft', { ref: refOf(draft), change: { kind: 'edit', id: point.id, field, text } });
  }
  await reopen();
  draft = await ask('readDeliveryDraft', key);
  expect(draft.points.find((entry) => entry.id === point.id)!.paragraphs.map((paragraph) => paragraph.handEdit)).toEqual(['第三章旧账的去向', '那十七笔欠款后来如何？', '请确认是否需要补一句交代。']);
  const preview = await ask('previewAuthorOutline', refOf(draft)), destination = join(roots.inputRoot, '作者讨论提纲.docx');
  await expect(ask('exportAuthorOutline', { ref: preview.ref, digest: preview.digest, destination }, false)).rejects.toMatchObject({ code: 'EXPORT_POLICY_UNAVAILABLE' });
  const receipt = await ask('exportAuthorOutline', { ref: preview.ref, digest: preview.digest, destination });
  expect(receipt).toMatchObject({ outcome: 'created' });
  verifyAuthorOutline(readFileSync(destination), preview.paragraphs);
  const delivered = await ask('recordAuthorDelivery', { key, exportId: receipt.exportId });
  expect(delivered).toMatchObject({ exportId: receipt.exportId, deliveredAt: expect.any(String) as string });
  expect(texts(book)).toEqual(before);

  // A database handoff must keep the ledger, the editor's wording and the
  // historic receipt together without authorizing a new export.
  const archive = join(roots.inputRoot, '合成整稿审阅.ai7db');
  const prepared = await store.prepareDatabaseExport(archive, true);
  expect((await store.approveDatabaseExport(prepared.preparationId, true)).outcome).toBe('created');
  await close();
  const target = join(dirname(roots.dataRoot), 'merged-review-data');
  const receiver = await EditorialStore.open(target, roots.codeRoot);
  try {
    await receiver.prepareDatabaseMerge((await receiver.inspectDatabaseImport(archive)).previewId);
    receiver.markCleanShutdown();
  } finally { receiver.close(); }
  const merged = await EditorialStore.open(target, roots.codeRoot);
  try {
    const carried = await merged.wholeReview('inspectReviewLedger', { bookId, reviewRunId, revision: null }, false);
    expect(carried?.ledger.key).toEqual(ledger.key);
    expect(carried?.ledger.judgments.find((item) => item.judgmentId === judgment.judgmentId)?.decision)
      .toMatchObject({ choice: 'accept', revision: ledger.revision + 1 });
    const imported = await merged.wholeReview('readDeliveryDraft', key, false);
    expect(refOf(imported)).toEqual(refOf(draft));
    expect(imported.points.find((entry) => entry.id === point.id)?.paragraphs).toEqual(draft.points.find((entry) => entry.id === point.id)?.paragraphs);
    expect(imported.exports).toEqual([delivered]);
    await expect(merged.wholeReview('readDeliveryDraft', { ...key, bookId: other.bookId }, false)).rejects.toMatchObject({ code: 'DELIVERY_NOT_ALLOWED' });
    await expect(merged.wholeReview('exportAuthorOutline', { ref: preview.ref, digest: preview.digest, destination }, false)).rejects.toMatchObject({ code: 'EXPORT_POLICY_UNAVAILABLE' });
    merged.markCleanShutdown();
  } finally { merged.close(); }
});
const refOf = ({ key, ledgerRevision, version }: WholeReviewOperationMap['readDeliveryDraft']['output']) => ({ key, ledgerRevision, version });

it('writes an exact batch under the live manuscript authority and the Book’s real protections, records no decision, and undoes after a restart', async () => {
  const { book, reviewRunId, target } = await started();
  await driver.drive(reviewRunId);
  await reopen();
  const { ledger } = await ledgerOf(book.bookId, reviewRunId), before = texts(book);
  const preview = await ask('previewLightEdit', target);
  expect(preview.batchUnavailable).toBeNull();
  expect(preview.rows.map((row) => [row.original, row.proposed, row.exclusion])).toEqual(LISTS.map(() => ['、、', '、', null]));
  const prepared = await ask('prepareLightEdit', { ...target, previewId: preview.previewId, selectedIds: preview.rows.map((row) => row.id) });
  expect(texts(book)).toEqual(before);
  const change = await ask('confirmLightEdit', { ...target, confirmationId: prepared.confirmationId });
  const corrected = before.map((text) => text.replace('、、', '、'));
  expect(texts(book)).toEqual(corrected);
  // The edit is the manuscript's own step and the ledger's own history is unmoved by it.
  expect((await ledgerOf(book.bookId, reviewRunId)).ledger).toMatchObject({ revision: ledger.revision, freshness: { state: 'manuscript-changed' } });
  expect((await ledgerOf(book.bookId, reviewRunId)).ledger.members.every((member) => member.decision === null)).toBe(true);
  await expect(ask('confirmLightEdit', { ...target, confirmationId: prepared.confirmationId })).rejects.toMatchObject({ code: 'LIGHT_EDIT_PREVIEW' });
  await expect(ask('previewLightEdit', target)).rejects.toMatchObject({ code: 'LIGHT_EDIT_STALE' });
  await reopen();
  expect(store.getManuscriptApplyOutcome(book.manuscriptId, book.branchId, prepared.confirmationId).application).toMatchObject({ effectId: change.effectId, changeCount: 2 });
  expect(store.undoManuscript(book.manuscriptId, book.branchId, change.workingDigest, change.stepId).blocked).toBe(false);
  expect(texts(book)).toEqual(before);
});

it('refuses the whole batch when the view, the permission or a protection is not what was previewed, and recovers on a new preview', async () => {
  const { book, reviewRunId, target } = await started();
  await driver.drive(reviewRunId);
  const other = await started('合成另一部'), before = texts(book);
  await ask('syncReviewLedger', { bookId: other.book.bookId, reviewRunId: other.reviewRunId });
  const ready = async () => {
    const preview = await ask('previewLightEdit', target);
    expect(preview.rows.map((row) => row.exclusion)).toEqual([null, null]);
    return ask('prepareLightEdit', { ...target, previewId: preview.previewId, selectedIds: preview.rows.map((row) => row.id) });
  };
  const refused = async (confirmationId: string, code: string) => {
    await expect(ask('confirmLightEdit', { ...target, confirmationId })).rejects.toMatchObject({ code });
    expect(texts(book)).toEqual(before);
  };
  // Another Book's manuscript is not this review's, and opening its view ends this one's.
  for (const wrong of [{ manuscriptId: other.book.manuscriptId }, { branchId: other.book.branchId }]) await expect(ask('previewLightEdit', { ...target, ...wrong })).rejects.toMatchObject({ code: 'LIGHT_EDIT_SOURCE' });
  await expect(ask('previewLightEdit', { ...target, bookId: other.book.bookId })).rejects.toMatchObject({ code: 'REVIEW_RUN_NOT_FOUND' });
  let prepared = await ready();
  await ask('previewLightEdit', other.target);
  await refused(prepared.confirmationId, 'LIGHT_EDIT_PREVIEW');
  // A preview does not outlive the service that answered it.
  prepared = await ready();
  await reopen();
  await refused(prepared.confirmationId, 'LIGHT_EDIT_PREVIEW');
  // 🔒 锁定 after the preview: no permission, and nothing of the batch is written.
  prepared = await ready();
  const { manuscriptId, branchId } = book, blockId = prepared.selected[0]!.blockId;
  const lock = (locked: boolean) => store.setAiEditLocks({ manuscriptId, branchId, targets: [{ kind: 'block', blockId }], locked, expectedLocksDigest: store.inspectAiEditLocks({ manuscriptId, branchId }).digest });
  lock(true);
  await refused(prepared.confirmationId, 'LIGHT_EDIT_STALE');
  lock(false);
  // The imported original was touched, is unreadable, and is then back: read outside the write lock, looked at again inside it.
  const original = file((db) => String(db.prepare('SELECT o.relative_key key FROM content_objects o JOIN source_versions s ON s.object_digest = o.object_digest WHERE s.book_id = ?').get(book.bookId)!.key));
  const path = join(roots.dataRoot, 'objects', ...original.split('/')), bytes = readFileSync(path);
  prepared = await ready();
  utimesSync(path, new Date(0), new Date(0));
  await refused(prepared.confirmationId, 'LIGHT_EDIT_CONTEXT');
  prepared = await ready();
  rmSync(path);
  await refused(prepared.confirmationId, 'LIGHT_EDIT_CONTEXT');
  const held = await ask('previewLightEdit', target);
  expect(held.batchUnavailable).toContain('逐条核对');
  await expect(ask('prepareLightEdit', { ...target, previewId: held.previewId, selectedIds: [held.rows[0]!.id] })).rejects.toMatchObject({ code: 'LIGHT_EDIT_CONTEXT' });
  writeFileSync(path, bytes);
  // A protected style nobody can place closes the Book; the changed brief alone already makes the review's answer old.
  prepared = await ready();
  store.updateBookBrief({ bookId: book.bookId, expectedVersion: 1, fields: { ...BRIEF, protectedStyle: '全书顿号照原样' } });
  await refused(prepared.confirmationId, 'LIGHT_EDIT_STALE');
  store.updateBookBrief({ bookId: book.bookId, expectedVersion: 2, fields: BRIEF });
  await expect(ask('previewLightEdit', target)).rejects.toMatchObject({ code: 'LIGHT_EDIT_STALE' });
  expect(count('manuscript_effect_intents')).toBe(0);
});

it('keeps a content choice through a restart, for the Book it was made on', async () => {
  const { book } = await started(), other = await importReadThroughBook(store, roots.inputRoot, '合成另一部');
  const view = await ask('inspectEditorialContent', { bookId: book.bookId });
  const choice = { bookId: book.bookId, groupId: 'K04', version: 1, ruleId: null, action: 'disable', reason: '合成选择', expectedSequence: view.sequence } as const;
  const chosen = await ask('chooseEditorialContent', choice);
  await expect(ask('chooseEditorialContent', choice)).rejects.toMatchObject({ code: expect.stringContaining('EDITORIAL_CONTENT') as string });
  await reopen();
  expect(await ask('inspectEditorialContent', { bookId: book.bookId })).toEqual(chosen);
  const untouched = await ask('inspectEditorialContent', { bookId: other.bookId });
  expect(untouched.groups).not.toEqual(chosen.groups);
  await expect(ask('inspectEditorialContent', { bookId: randomUUID() })).rejects.toMatchObject({ code: 'BOOK_NOT_FOUND' });
});

it.each([120, 121] as const)('opens a library of revision %i, keeps its reviews, and opens a ledger on one when asked', async (revision) => {
  const { book, reviewRunId } = await started();
  await driver.drive(reviewRunId);
  const before = texts(book);
  await close();
  const added = file((db) => asEarlierRevision(db, revision));
  expect(added).toEqual(expect.arrayContaining(['review_ledgers']));
  await open();
  expect(file((db) => db.prepare('PRAGMA user_version').get()!.user_version)).toBe(124);
  for (const table of added) expect(count(table), table).toBe(0);
  expect(texts(book)).toEqual(before);
  // Read first, without a record; opened only when it is asked for.
  expect(await ledgerOf(book.bookId, reviewRunId)).toMatchObject({ ledger: { revision: 0 }, history: [] });
  expect(await ask('inspectReviewLedger', { bookId: book.bookId, reviewRunId: null, revision: null })).toBeNull();
  expect(await ask('syncReviewLedger', { bookId: book.bookId, reviewRunId })).toMatchObject({ revision: 1, outcome: 'recorded' });
});

it('sends 事实核查 its procedure, then the brief, then the Book’s rule, each once', async () => {
  await reopen({}, () => ({ kind: 'adapter-failure', code: 'CAPTURED_STOP', message: 'stop', status: 400 }));
  store.saveSearchBackendCredential('search-tinyfish', null, 'ready');
  store.selectSearchBackend('search-tinyfish');
  const { bookId } = await importReadThroughBook(store, roots.inputRoot, '合成次序', BOOK);
  const stock = store.procedureLibrary({ action: 'inspect' }).procedures.find((entry) => entry.procedureId === 'ai7-procedure/factual-claim-check')!;
  const { procedureId, version, digest, document } = stock;
  const edited = store.procedureLibrary({ action: 'save', input: { procedureId, basedOn: { procedureId, version, digest }, title: document.title, editorInstruction: '合成工序要求', stages: document.stages } })
    .procedures.find((entry) => entry.procedureId === procedureId && entry.document.editorInstruction === '合成工序要求')!;
  store.procedureLibrary({ action: 'select', bookId, procedure: { procedureId, version: edited.version, digest: edited.digest } });
  store.updateBookBrief({ bookId, expectedVersion: 0, fields: BRIEF });
  for (const categoryId of ['factual-review', 'typos-and-usage']) store.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'book', bookId }, categoryId, text: '合成本书规则', effect: 'guide' });
  const { reviewRunId } = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: ['factual-review', 'typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, capture.policy).projection.run!;
  await driver.drive(reviewRunId);
  const systems = [...new Set(capture.wireRequests.map((request) => request.messages.find((message) => message.role === 'system')!.content))];
  const holds = (words: string) => systems.filter((system) => system.split(words).length === 2);
  expect([holds('合成乡土小说').length, holds('合成本书规则').length]).toEqual([systems.length, systems.length]);
  // A check whose contract is its category's carries the rules inside that contract; only here are all three wrapped one over another.
  const [factual] = holds('合成工序要求');
  expect(['合成工序要求', '合成乡土小说', '合成本书规则'].map((words) => factual!.indexOf(words))).toEqual(
    ['合成工序要求', '合成乡土小说', '合成本书规则'].map((words) => factual!.indexOf(words)).sort((a, b) => a - b));
});
