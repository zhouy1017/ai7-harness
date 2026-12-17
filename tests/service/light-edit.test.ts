import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderLightEdit } from '../../src/renderer/light-edit.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { BoundedManuscriptStore } from '../../src/service/bounded-manuscript.js';
import { EditorialContentService, type MechanicalContext } from '../../src/service/editorial-content/service.js';
import { installEditorialContentSchema } from '../../src/service/editorial-content/state.js';
import { EditorialMarkStore } from '../../src/service/editorial-marks.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { openLightEditService } from '../../src/service/light-edit-adapter.js';
import { LightEditService, lightEditSelection } from '../../src/service/light-edit.js';
import type { LightEditFinding, LightEditReaders, LightEditTask } from '../../src/service/light-edit-review.js';
import { ManuscriptApplyStore } from '../../src/service/manuscript-apply.js';
import { ManuscriptSourceObjects } from '../../src/service/manuscript/source-objects.js';
import type { ReplacementRevisionStores } from '../../src/service/replacement-revisions.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { installReviewLedgerSchema } from '../../src/service/review/review-ledger-schema.js';
import { EditorialStore } from '../../src/service/store.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { EMPTY_BOOK_BRIEF } from '../../src/shared/protocol/book-brief.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import type { LightEditRange, LightEditScope } from '../../src/shared/protocol/light-edit.js';
import { installMiniDom, type MiniElement } from '../support/mini-dom.js';
import { launchComprehensive } from '../support/comprehensive-review.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { writeSyntheticDocx } from '../support/synthetic-docx.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

let roots: ServiceTestRoots;
let store: EditorialStore;
let stores: ReplacementRevisionStores;
let scope: LightEditScope;
let service: LightEditService;
let readers: LightEditReaders;
let findings: LightEditFinding[];
let task: LightEditTask;
let context: MechanicalContext;
const first = '𠀀甲、、乙、、丙、、丁。';
const second = '茶、、水、盐。';
const localCheck: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [],
  numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [] };
const whole = { kind: 'whole' as const, fromChapterBlockId: null, toChapterBlockId: null };
const constraints = (reason: string | null = null, digest = 'current') => ({ reason, digest, rules: [] });
const ledger = () => ({ ...task, ledgerRevisionId: 'ledger-1', context, findings: () => findings });
const window = () => store.getManuscriptWindow(scope.manuscriptId, scope.branchId, null);
const history = () => store.inspectEditorHistory(scope.manuscriptId, scope.branchId);
const texts = () => window().blocks.filter(b => b.kind === 'paragraph').map(b => b.text);
const select = async (...selectedIds: string[]) => service.prepare({ previewId: (await service.preview()).previewId, selectedIds });
function connect() {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  const lifetime = db.prepare("SELECT lifetime_id FROM service_lifetimes WHERE outcome = 'running' ORDER BY started_at DESC LIMIT 1").get()!;
  const manuscript = new BoundedManuscriptStore(db, new ManuscriptSourceObjects(db, () => { throw new Error('no embedded objects'); }));
  const marks = new EditorialMarkStore(db);
  stores = { db, manuscript, marks, apply: new ManuscriptApplyStore(db, manuscript, marks, String(lifetime.lifetime_id)) };
  service = new LightEditService(stores, scope, readers);
}

beforeEach(async () => {
  roots = await createSeededServiceTestRoots();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const path = join(roots.inputRoot, '核红.docx');
  await writeSyntheticDocx(path, { paragraphs: [{ style: 'Title', text: '核红' }, { text: first }, { text: second }] });
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion,
    { kind: 'new-book', choiceId: 'new-book', confirmedTitle: staged.titleSuggestion.value }, false);
  const commitId = randomUUID();
  const { bookId, manuscriptId, branchId } = await store.commitNewBookImport({
    draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  store.updateBookBrief({ bookId, expectedVersion: 0, fields: { ...EMPTY_BOOK_BRIEF, period: { background: null, scale: 'light' } } });
  const launched = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'],
    scope: whole, localCheck }, resolveSourceCheckoutLaunchPolicySync(roots.codeRoot));
  const revisionId = store.getManuscriptWindow(manuscriptId, branchId, null).revisionId;
  scope = { bookId, manuscriptId, branchId, revisionId, reviewRunId: launched.projection.run!.reviewRunId };
  const blocks = window().blocks.filter(b => b.kind === 'paragraph');
  context = { register: 'light', speakers: [], exceptions: [], keptPassages: [], bookTerms: [], existingFindings: [], verseBlockIds: [] };
  // Isolated refusal cases vary the observations. openLedger below uses the production readers.
  readers = {
    ledger, applyAuthority: () => 'current-grant', readReviewExceptions: () => constraints(),
  };
  connect();
  task = { ...scope, pin: new EditorialContentService(stores.db).freeze(bookId) };
  const scan = await new EditorialContentService(stores.db).scanMechanical(task.pin, branchId, context);
  findings = scan.items.map(({ itemId, anchor, ruleId, ruleVersion, proposed, basis }, index) => ({
    id: String(index), itemId, blockId: anchor.blockId, blockDigest: blocks.find(b => b.blockId === anchor.blockId)!.digest,
    fromGrapheme: anchor.fromGrapheme, toGrapheme: anchor.toGrapheme, categoryId: 'local-text-check',
    ruleId, ruleVersion, proposed, basis, decision: 'undecided', level: 'verbatim', words: anchor.quote,
  }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  stores?.db.close();
  store.markCleanShutdown();
  store.close();
  await roots.dispose();
});

function mark(kind: 'annotation' | 'change-suggestion', fromGrapheme: number, toGrapheme: number) {
  const { blockId, blockDigest } = findings[0]!;
  return store.createEditorialMark({ manuscriptId: scope.manuscriptId, branchId: scope.branchId,
    windowStartBlockId: blockId, clientMarkId: randomUUID(), baseRevisionId: scope.revisionId, expectedJournalSequence: window().journalSequence,
    blockId, baseBlockDigest: blockDigest, fromGrapheme, toGrapheme, selectedText: graphemesOf(first).slice(fromGrapheme, toGrapheme).join(''),
    kind, highlightColor: null, body: kind === 'annotation' ? '留意此处' : '', proposedText: kind === 'annotation' ? null : '，', rationale: null }).markId;
}

it('saves the chosen occurrences as one revision and one receipt, restoring exact ranges and annotation anchors after restart', async () => {
  const before = window();
  const marks = [mark('annotation', 3, 4), mark('annotation', 7, 10)];
  const anchors = () => marks.map(id => {
    const { fromGrapheme, toGrapheme, anchorState } = store.getEditorialMarkCard(scope.manuscriptId, scope.branchId, id);
    return { fromGrapheme, toGrapheme, anchorState };
  });
  const pinned = anchors();
  const { confirmationId, selected } = await select('0', '2', '3');
  expect(selected.map(s => s.id)).toEqual(['0', '2', '3']);
  expect(texts()).toEqual([first, second]);
  const result = service.confirm(confirmationId);
  expect(result.newRevisionId).not.toBe(scope.revisionId);
  expect(window()).toMatchObject({ revisionId: result.newRevisionId, journalSequence: before.journalSequence + 1 });
  expect(texts()).toEqual(['𠀀甲、乙、、丙、丁。', '茶、水、盐。']);
  const moved = anchors();
  expect(moved).not.toEqual(pinned);
  expect(history().undo).toMatchObject({ stepId: result.stepId, kind: 'accept-batch', changeCount: 3 });
  expect(() => service.confirm(confirmationId)).toThrowError(expect.objectContaining({ code: 'LIGHT_EDIT_CONFIRMATION' }));
  await expect(service.preview()).rejects.toThrowError(expect.objectContaining({ code: 'LIGHT_EDIT_STALE' }));
  stores.db.close();
  store.markCleanShutdown();
  store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  connect();
  expect(stores.apply.outcome(scope.manuscriptId, scope.branchId, confirmationId).application)
    .toMatchObject({ effectId: result.effectId, changeCount: 3, interaction: 'confirm-batch-apply' });
  expect(() => service.confirm(confirmationId)).toThrowError(expect.objectContaining({ code: 'LIGHT_EDIT_CONFIRMATION' }));
  const undone = store.undoManuscript(scope.manuscriptId, scope.branchId, result.workingDigest, result.stepId);
  expect(undone.blocked).toBe(false);
  expect(texts()).toEqual([first, second]);
  expect(anchors()).toEqual(pinned);
  expect(lightEditSelection(stores, scope, result.stepId).map(r => [r.fromGrapheme, r.toGrapheme])).toEqual([[2, 4], [8, 10], [1, 3]]);
  store.redoManuscript(scope.manuscriptId, scope.branchId, undone.workingDigest);
  expect(anchors()).toEqual(moved);
  expect(texts()).toEqual(['𠀀甲、乙、、丙、丁。', '茶、水、盐。']);
});

it('rolls back the entire Apply, receipt, marks, history and version when the checkpoint fails, then accepts a fresh preview', async () => {
  const before = window();
  const { confirmationId } = await select('0', '3');
  const finish = stores.manuscript.finalizeManuscriptCheckpointWork.bind(stores.manuscript);
  vi.spyOn(stores.manuscript, 'finalizeManuscriptCheckpointWork').mockImplementationOnce(id => finish(id, () => { throw new Error('checkpoint failure'); }));
  expect(() => service.confirm(confirmationId)).toThrow('checkpoint failure');
  expect(stores.apply.outcome(scope.manuscriptId, scope.branchId, confirmationId).state).toBe('not-committed');
  expect(history().undo).toBeNull();
  expect(window()).toEqual(before);
  service.confirm((await select('0', '3')).confirmationId);
  expect(texts()).toEqual(['𠀀甲、乙、、丙、、丁。', '茶、水、盐。']);
});

it('checks real block locks and competing suggestions again, refusing every member on drift', async () => {
  const { manuscriptId, branchId } = scope;
  const target = { kind: 'block' as const, blockId: findings[0]!.blockId };
  const lock = (locked: boolean) => store.setAiEditLocks({ manuscriptId, branchId, targets: [target], locked,
    expectedLocksDigest: store.inspectAiEditLocks({ manuscriptId, branchId }).digest });
  const prepared = await select('0', '3');
  lock(true);
  expect(() => service.confirm(prepared.confirmationId)).toThrow('锁定');
  expect((await service.preview()).rows[0]!.exclusion).toContain('锁定');
  lock(false);
  const next = await select('0', '3');
  mark('change-suggestion', 3, 4);
  expect(() => service.confirm(next.confirmationId)).toThrow('其他修改建议');
  expect(texts()).toEqual([first, second]);
  expect(history().undo).toBeNull();
});

it('rejects guessed, stitched and relocated quotations even when the same punctuation exists elsewhere', async () => {
  const original = findings;
  for (const level of ['context', 'candidates', 'unlocated'] as const) {
    findings = original.map(item => ({ ...item, level }));
    expect((await service.preview()).rows.every(row => row.original === null && row.exclusion)).toBe(true);
  }
  findings = [{ ...original[0]!, fromGrapheme: 5, toGrapheme: 7 }, { ...original[3]!, toGrapheme: 4 }];
  expect((await service.preview()).rows.map(row => row.exclusion)).toEqual(['规则命中位置或拟改文字不符。', '未能逐字核对所审稿次。']);
  await expect(select('0')).rejects.toThrow('位置');
  expect(texts()).toEqual([first, second]);
});

it('never takes client assertions, overlapping ranges or another rule as permission to write', async () => {
  findings[1] = { ...findings[1]!, ruleId: 'SPACE-01' };
  findings.push({ ...findings[0]!, id: 'duplicate' });
  const preview = await service.preview();
  expect(preview.rows.map(row => row.exclusion)).toEqual(['修改范围重叠，请逐处核对。', '这项建议需要逐条判断。', null, null, '修改范围重叠，请逐处核对。']);
  const forged = { previewId: preview.previewId, selectedIds: ['0'], rows: [{ ...preview.rows[0], exclusion: null }] };
  expect(() => service.prepare(forged)).toThrow('重叠');
  await expect(select('1')).rejects.toThrow('逐条判断');
  await expect(select('missing')).rejects.toThrow('不在本次预览');
  await expect(select('3', '3')).rejects.toThrow('不同的修改');
  expect(() => service.confirm(preview.previewId)).toThrow('确认已失效');
  await expect(new LightEditService(stores, { ...scope, bookId: randomUUID() }, readers).preview()).rejects.toThrow('本书');
  expect(history().undo).toBeNull();
});

it('requires service context and an exact K02 occurrence, exposes unrun checks and leaves unsettled registers out', async () => {
  const pending = service.preview();
  expect(stores.db.isTransaction).toBe(false);
  context = { ...context, register: 'contemporary' };
  await expect(pending).rejects.toMatchObject({ code: 'LIGHT_EDIT_STALE' });
  const preview = await service.preview();
  expect(preview.gaps).toContainEqual(expect.objectContaining({ groupId: 'K02', code: 'TERMS_MISSING' }));
  expect(preview.rows[0]).toMatchObject({ basis: expect.stringContaining('并列词语'), exclusion: null });
  for (const register of [null, 'preserve'] as const) {
    readers.ledger = () => ({ ...ledger(), context: { ...context, register } });
    expect((await service.preview()).rows.every(row => row.exclusion?.includes(register ? '原貌保留' : '尺度未定'))).toBe(true);
  }
  readers.ledger = ledger;
  findings[0] = { ...findings[0]!, itemId: null };
  findings[1] = { ...findings[1]!, ruleVersion: 2 };
  findings[2] = { ...findings[2]!, proposed: '，' };
  expect((await service.preview()).rows.map(r => r.exclusion)).toEqual([
    '检查规则缺失或命中已变。', '这项建议需要逐条判断。', '规则命中位置或拟改文字不符。', null,
  ]);
  readers.ledger = () => ({ ...ledger(), context: null });
  await expect(service.preview()).rejects.toMatchObject({ code: 'LIGHT_EDIT_CONTEXT' });
  expect(history().undo).toBeNull();
});

it('returns both choices to preview on disable and surfaces withdrawal gaps from the original K02 pin', async () => {
  const { db } = stores;
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'editorial_content_events'").get()) installEditorialContentSchema(db);
  const content = new EditorialContentService(db);
  const ready = await select('0', '3');
  content.choose({ bookId: scope.bookId, groupId: 'K02', version: 1, ruleId: null, action: 'disable', reason: '停用此组',
    expectedSequence: content.inspect(scope.bookId).sequence });
  expect(() => service.confirm(ready.confirmationId)).toThrowError(expect.objectContaining({
    code: 'LIGHT_EDIT_STALE', changes: [0, 3].map(i => expect.objectContaining({ itemId: findings[i]!.itemId, code: 'CONTENT_CHANGED' })),
  }));
  await expect(service.preview()).rejects.toThrow('没有启用');
  expect(stores.apply.outcome(scope.manuscriptId, scope.branchId, ready.confirmationId).state).toBe('not-committed');
  content.choose({ bookId: null, groupId: 'K02', version: 1, ruleId: null, action: 'withdraw', reason: '撤回此版',
    expectedSequence: content.inspect(null).sequence });
  await expect(service.preview()).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_UNAVAILABLE',
    gaps: [expect.objectContaining({ groupId: 'K02', code: 'WITHDRAWN' })] });
  expect(texts()).toEqual([first, second]);
  expect(history().undo).toBeNull();
});

it('rechecks the selected occurrences in the writer transaction and never applies the remainder after one book exception', async () => {
  const ready = await select('0', '3');
  const { itemId, blockId, fromGrapheme, toGrapheme } = findings[3]!;
  context = { ...context, exceptions: [{ exceptionId: 'keep', range: { blockId, fromGrapheme, toGrapheme },
    ruleId: 'PUNC-01', literal: null, speaker: null }] };
  const run = EditorialContentService.prototype.recheckMechanical;
  const recheck = vi.spyOn(EditorialContentService.prototype, 'recheckMechanical').mockImplementationOnce(function (this: EditorialContentService, ...args) {
    expect(stores.db.isTransaction).toBe(true);
    return run.apply(this, args);
  });
  expect(() => service.confirm(ready.confirmationId)).toThrowError(expect.objectContaining({
    changes: [{ itemId, code: 'NOT_FOR_BATCH', message: '本书例外适用于这一处。' }],
  }));
  expect(recheck).toHaveBeenCalledWith(task.pin, scope.bookId, scope.branchId, context, [findings[0]!.itemId, itemId]);
  expect(texts()).toEqual([first, second]);
  expect(history().undo).toBeNull();
  expect(() => service.confirm(ready.confirmationId)).toThrow('确认已失效');
  expect((await service.preview()).rows[3]!.exclusion).toContain('本书例外');
  service.confirm((await select('0')).confirmationId);
  expect(texts()).toEqual(['𠀀甲、乙、、丙、、丁。', second]);
});

it('re-reads the rule, its exceptions, Apply permission, preference and local decision before any mark is produced', async () => {
  const initial = { ...readers };
  const check = async (patch: Partial<LightEditReaders>, reason: string) => {
    const ready = await select('0', '3');
    Object.assign(readers, patch);
    expect(() => service.confirm(ready.confirmationId)).toThrow(reason);
    expect(stores.apply.outcome(scope.manuscriptId, scope.branchId, ready.confirmationId).state).toBe('not-committed');
    Object.assign(readers, initial);
  };
  await check({ applyAuthority: () => null }, '授权');
  await check({ applyAuthority: () => 'replaced-grant' }, '授权已变');
  await check({ readReviewExceptions: (_db, target) => constraints(target.manuscriptRevisionId === scope.revisionId &&
    target.categoryId === 'punctuation' && target.fromGrapheme === 2 && target.replacement === '、' ? '本书例外' : null) }, '本书例外');
  await check({ readReviewExceptions: () => constraints(null, 'changed') }, '本书例外或偏好已变');
  await check({ readReviewExceptions: () => { throw new Error('无法读取本书偏好'); } }, '无法读取本书偏好');
  await check({ ledger: () => ({ ...ledger(), context: { ...context, register: null } }) }, '语体尺度未定');
  await check({ ledger: () => ({ ...ledger(), context: { ...context, register: 'preserve' } }) }, '原貌保留');
  await check({ ledger: () => ({ ...ledger(), context: { ...context, verseBlockIds: [findings[0]!.blockId] } }) }, '重新预览');
  await check({ ledger: () => ({ ...ledger(), ledgerRevisionId: 'ledger-2' }) }, '审阅决定已变');
  for (const decision of ['keep', 'rejected', 'collapsed', 'changed'] as const) {
    await check({ ledger: () => ({ ...ledger(), ledgerRevisionId: 'ledger-2', findings: () => findings.map(f => ({ ...f, decision })) }) }, '重新预览');
  }
  expect(history().undo).toBeNull();
  findings[0] = { ...findings[0]!, decision: 'accepted' };
  const next = await select('0');
  expect(texts()).toEqual([first, second]);
  service.confirm(next.confirmationId);
  expect(texts()).toEqual(['𠀀甲、乙、、丙、、丁。', second]);
});

async function openLedger() {
  const { db } = stores;
  // Freeze a real whole-review snapshot in the disposable store. No driver runs and the offline transport sees no requests.
  const governor = new ModelRequestGovernor();
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, () => undefined);
  try {
    store.saveSearchBackendCredential('search-tinyfish', null, 'ready');
    store.selectSearchBackend('search-tinyfish');
    const launched = await launchComprehensive(store, capture.policy, scope.bookId, { ...localCheck,
      tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } });
    scope = { ...scope, reviewRunId: launched.reviewRunId };
    expect(capture.requests).toHaveLength(0);
  } finally {
    await capture.owner.dispose();
    governor.close();
    await governor.whenIdle();
  }
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'review_ledgers'").get()) installReviewLedgerSchema(db);
  const { bookId, reviewRunId, revisionId: manuscriptRevisionId } = scope;
  const { blockId, fromGrapheme, toGrapheme } = findings[3]!;
  const ledgers = new ReviewLedgers(db, { readThrough: () => ({
    reviewRunId, manuscriptRevisionId, state: 'running', detail: '核对中', resume: 'wait', blocks: [], obligations: [],
    judgments: [{ judgmentKey: 'style', standing: 'standing', standingReason: null, claim: '核对列举格式', severity: 'note',
      primaryAnchors: [{ blockId, fromGrapheme, toGrapheme, expectedText: '、、' }], findings: [], premises: null,
      counterexample: null, risk: null, outwardWording: null }],
  }) });
  const { ledgerId, revision } = ledgers.open(bookId, reviewRunId);
  const ports = { protections: () => context, applyAuthority: readers.applyAuthority };
  service = openLightEditService(stores, scope, ports);
  return { ledgers, ledgerId, revision, ports };
}

it('reads real ledger decisions and #1862 words, refuses the whole stale batch, and exposes the changed manuscript to the ledger', async () => {
  const { bookId } = scope;
  const { ledgers, ledgerId, revision } = await openLedger();
  const read = () => ledgers.read(bookId, ledgerId);
  const preview = await service.preview();
  expect(preview.rows.map(row => [row.original, row.fromGrapheme, row.exclusion])).toEqual([2, 5, 8, 1].map(i => ['、、', i, null]));
  const ids = [preview.rows[0]!.id, preview.rows[3]!.id];
  const ready = service.prepare({ previewId: preview.previewId, selectedIds: ids });
  const held = ledgers.decide({ bookId, ledgerId, expectedRevision: revision, clientCommandId: randomUUID(), note: null,
    subject: { kind: 'judgment', id: read().judgments[0]!.judgmentId }, choice: 'keep-here' });
  expect(() => service.confirm(ready.confirmationId)).toThrow('本处保留');
  expect(texts()).toEqual([first, second]);
  expect((await service.preview()).rows[3]!.exclusion).toContain('本处保留');
  const result = service.confirm((await select(ids[0]!)).confirmationId);
  expect(result.ledgerRevisionId).toBe(`${ledgerId}:${held.revision}`);
  expect(texts()).toEqual(['𠀀甲、乙、、丙、、丁。', second]);
  expect(read().freshness).toMatchObject({ state: 'manuscript-changed', changedBlocks: 1 });
  store.undoManuscript(scope.manuscriptId, scope.branchId, result.workingDigest, result.stepId);
  expect(read().freshness.state).toBe('current');
});

it('requires the original task and trusted layout and refuses a changed book brief at Apply', async () => {
  const { ports } = await openLedger();
  await expect(openLightEditService(stores, task, ports).preview()).rejects.toMatchObject({ code: 'LIGHT_EDIT_PIN' });
  const manual = openLightEditService(stores, scope, { ...ports, protections: () => null });
  const held = await manual.preview();
  expect(held.batchUnavailable).toContain('特殊版式');
  expect(held.rows.every(row => row.original === '、、' && row.exclusion === held.batchUnavailable)).toBe(true);
  expect(() => manual.prepare({ previewId: held.previewId, selectedIds: [held.rows[0]!.id] })).toThrow('逐条核对');
  const preview = await service.preview();
  const ready = service.prepare({ previewId: preview.previewId, selectedIds: [preview.rows[0]!.id] });
  expect(() => service.confirm(ready.confirmationId, { ...scope, bookId: randomUUID() })).toThrow('不属于本书');
  expect(() => service.confirm(ready.confirmationId, { ...scope, reviewRunId: randomUUID() })).toThrow('这次审阅');
  store.updateBookBrief({ bookId: scope.bookId, expectedVersion: 1, fields: { ...EMPTY_BOOK_BRIEF, period: { background: null, scale: 'original' } } });
  expect(() => service.confirm(ready.confirmationId)).toThrow('简报已改');
  expect(texts()).toEqual([first, second]);
  expect(history().undo).toBeNull();
});

it('rereads a real punctuation exception at confirmation without writing any selected change', async () => {
  await openLedger();
  const preview = await service.preview();
  const { confirmationId } = service.prepare({ previewId: preview.previewId, selectedIds: preview.rows.map(row => row.id) });
  store.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'book', bookId: scope.bookId },
    categoryId: 'typos-and-usage', text: '列举中的双顿号需由编辑核对。', effect: 'guide' });
  expect(() => service.confirm(confirmationId)).toThrow('本书有适用的编辑例外');
  expect((await service.preview()).rows.every(row => row.exclusion?.includes('编辑例外'))).toBe(true);
  expect(texts()).toEqual([first, second]);
  expect(history().undo).toBeNull();
});

it('invalidates preparation on a changed decision and rejects a real journal edit even outside the selection', async () => {
  const preview = await service.preview();
  findings[0] = { ...findings[0]!, decision: 'keep' };
  expect(() => service.prepare({ previewId: preview.previewId, selectedIds: ['0', '3'] })).toThrow('本处保留');
  const { confirmationId } = await select('3');
  const { blockId, blockDigest } = findings[0]!;
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: scope.manuscriptId, branchId: scope.branchId,
    baseRevisionId: scope.revisionId, blockId, windowStartBlockId: blockId, baseBlockDigest: blockDigest,
    expectedJournalSequence: window().journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '另' });
  expect(() => service.confirm(confirmationId)).toThrowError(expect.objectContaining({ code: 'LIGHT_EDIT_STALE' }));
  expect(texts()).toEqual(['另' + first, second]);
  expect(history().undo?.kind).toBe('typing');
});

it('runs the Chinese preview against the actual service and restores an editor selection only after a successful undo', async () => {
  const restore = installMiniDom();
  let selection: LightEditRange | null = { blockId: findings[0]!.blockId, fromGrapheme: 1, toGrapheme: 10 };
  const before = selection;
  const changed = vi.fn(async () => { selection = null; });
  const view = renderLightEdit({
    scope, ready: () => true, locate: range => { selection = range; }, changed, errorMessage: error => (error as Error).message,
    rememberSelection() { const saved = selection; return () => { selection = saved; }; },
    preview: () => service.preview(), prepare: async input => service.prepare(input), confirm: async id => service.confirm(id),
    getManuscriptApplyOutcome: async i => store.getManuscriptApplyOutcome(i.manuscriptId, i.branchId, i.clientEffectId),
    inspectApplyReceipt: async input => store.inspectApplyReceipt(input), readAgreement: vi.fn(), recordAgreement: vi.fn(),
    undoManuscript: async i => store.undoManuscript(i.manuscriptId, i.branchId, i.expectedWorkingDigest, i.expectedStepId),
  });
  const panel = view.panel as unknown as MiniElement;
  const click = async (label: string) => {
    panel.querySelectorAll('button').find(b => b.textContent.includes(label))!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  try {
    for (const exception of [true, false]) {
      await view.preview();
      const checkbox = panel.querySelector('input')!;
      checkbox.checked = true;
      checkbox.dispatchEvent({ type: 'change' });
      await click('重新核对所选项');
      readers.readReviewExceptions = () => constraints(exception ? '本书例外' : null);
      await click('确认将');
      if (exception) {
        expect(panel.textContent).toContain('本书例外');
        expect(texts()).toEqual([first, second]);
        expect(changed).not.toHaveBeenCalled();
        readers.readReviewExceptions = () => constraints();
      }
    }
    expect(texts()).toEqual(['𠀀甲、乙、、丙、、丁。', second]);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ revisionId: scope.revisionId,
      newRevisionId: window().revisionId, ledgerRevisionId: 'ledger-1', changes: [expect.objectContaining({ id: '0' })] }), 'applied');
    expect(selection).toBeNull();
    await click('整批撤销');
    expect(texts()).toEqual([first, second]);
    expect(selection).toEqual(before);
  } finally { restore(); }
});
