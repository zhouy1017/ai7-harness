import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { chooseAuthorOutlineExport } from '../../src/main/author-outline-export.js';
import { mountDeliveryDrafts } from '../../src/renderer/delivery-drafts.js';
import { verifyAuthorOutline } from '../../src/service/author-outline.js';
import { DeliveryDrafts, type DeliveryEnvironment } from '../../src/service/delivery-drafts.js';
import { freshBodyPackage } from '../../src/service/docx-export.js';
import * as docx from '../../src/service/docx-export.js';
import * as catalogue from '../../src/service/editorial-content/catalogue.js';
import { EditorialContentService } from '../../src/service/editorial-content/service.js';
import { ManuscriptExportStore } from '../../src/service/manuscript-export.js';
import * as readThroughContent from '../../src/service/review/read-through-content.js';
import { EditorialStore } from '../../src/service/store.js';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import type { DeliveryChange, DeliveryDraft, DeliveryDraftApi, DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import {
  REVIEW_LEDGER_READ_THROUGH, REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_SCHEMA, type ReviewLedgerAnchor,
  type ReviewLedgerJudgmentProjection, type ReviewLedgerMemberProjection, type ReviewLedgerProjection,
} from '../../src/shared/protocol/review-ledger.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { installMiniDom, miniDocument } from '../support/mini-dom.js';

let roots: ServiceTestRoots;
let db: DatabaseSync;
let book: { bookId: string; manuscriptId: string; branchId: string; revisionId: string };
let blockIds: string[];
let source: ReviewLedgerProjection;
let key: DeliveryKey;
let drafts: DeliveryDrafts;
let denied: Parameters<DeliveryEnvironment['allowed']>[1] | null;
const database = () => new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
const open = () => new DeliveryDrafts(db, {
  dataRoot: roots.dataRoot, readLedger: () => source, allowed: (_, action) => denied !== action,
  manuscriptExport: new ManuscriptExportStore(db, {
    dataRoot: roots.dataRoot, readObject: vi.fn(), checkpointOwner: {
      createManuscriptCheckpointWork: vi.fn(), advanceManuscriptCheckpointWork: vi.fn(),
      finalizeManuscriptCheckpointWork: vi.fn(), cancelManuscriptCheckpointWork: vi.fn(),
    },
  }),
});

beforeAll(async () => {
  roots = await createSeededServiceTestRoots();
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  try {
    const path = join(roots.inputRoot, '合成稿.docx');
    await writeFile(path, freshBodyPackage('合成稿', ['花园', '湖面', '小径', '山坡'].map(s =>
      '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>').join('')));
    const staged = await store.stageSelectedManuscript(randomUUID(), path);
    const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion,
      { kind: 'new-book', choiceId: 'new-book', confirmedTitle: '合成稿' }, false);
    const commitId = randomUUID();
    const { bookId, manuscriptId, branchId } = await store.commitNewBookImport({
      draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId,
    });
    await store.acknowledgeImportCompletion(commitId);
    const window = store.getManuscriptWindow(manuscriptId, branchId, null);
    blockIds = window.blocks.map(block => block.blockId);
    book = { bookId, manuscriptId, branchId, revisionId: window.revisionId };
    store.markCleanShutdown();
  } finally { store.close(); }
  db = database();
});
afterAll(async () => { db?.close(); await roots?.dispose(); });
afterEach(() => vi.restoreAllMocks());

const eligible = { eligible: true, reason: null };
function anchor(position: number): ReviewLedgerAnchor {
  return { state: 'verbatim', blockId: blockIds[position - 1]!, position, fromGrapheme: 0, toGrapheme: 2,
    text: ['花园', '湖面', '小径', '山坡'][position - 1]!, quotation: { level: 'verbatim' } };
}
function judgment(position: number, outwardWording: string | null): ReviewLedgerJudgmentProjection {
  return {
    judgmentId: randomUUID(), judgmentKey: String(position), producer: 'read-through', standing: 'standing',
    standingReason: null, severity: position === 3 ? 'must' : 'should', claim: '讨论花园的色彩（内部分析）',
    primaryAnchors: [anchor(position)], relies: [], memberIds: [], premises: null, counterexample: null, risk: '风险暗记',
    outwardWording, decision: null, recheck: [], delivery: eligible,
  };
}
function member(position: number, mechanical: boolean): ReviewLedgerMemberProjection {
  return {
    memberId: String(position), kind: 'finding', checkId: 'local-text-check', checkLabel: '确定性检查',
    sources: [{ reviewRunId: key.runId, findingId: randomUUID(), ordinal: 1, markId: null }],
    severity: 'should', output: 'change-suggestion', riskPoint: false, mechanical,
    note: '编辑部备注', replacement: '庭院', clauseRef: null, stateLine: null, basis: [], anchor: anchor(position),
    relatedBlockIds: [], premises: null, decision: null, recheck: [], delivery: eligible, relies: [], handling: null,
  };
}

beforeEach(() => {
  denied = null;
  // This suite supplies a synthetic review. The saved-Run path is exercised in delivery-review-ledger.test.ts.
  vi.spyOn(readThroughContent, 'pinnedEditorialContent').mockReturnValue(new EditorialContentService(db).freeze(book.bookId));
  key = { bookId: book.bookId, revisionId: book.revisionId, runId: randomUUID(), view: 'outline', audience: 'author' };
  source = {
    schema: REVIEW_LEDGER_SCHEMA, revision: 1, latestRevision: 1,
    key: { ledgerId: randomUUID(), primaryReviewRunId: key.runId, bookId: book.bookId, manuscriptId: book.manuscriptId,
      manuscriptRevisionId: book.revisionId, manuscriptRevisionLabel: '第一稿', branchId: book.branchId },
    contributors: [{ reviewRunId: key.runId, runOrdinal: 1, scopeKind: 'whole', primary: true }],
    checks: [...REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_READ_THROUGH].map(c => ({
      ...c, track: c.checkId === 'read-through' ? 'read-through' : 'scan', required: true,
      state: c.checkId === 'factual-review' ? 'needs-verification' : 'done-no-findings', reason: null,
      findingCount: 0, intervals: [], coverage: { blocks: 4, coveredBlocks: 4, graphemes: 8, coveredGraphemes: 8 }, contributors: [],
    })),
    chapters: [{ chapterBlockId: blockIds[0]!, title: '第一章', level: 1, startPosition: 1, endPosition: 4, state: 'read',
      stateLabel: '已通读原文', blocks: 4, readBlocks: 4 }],
    members: [member(2, false), member(4, true)],
    judgments: [judgment(2, '未选条目'), judgment(3, '讨论花园的色彩'), judgment(1, null), {
      ...judgment(4, '拒绝史'), decision: { choice: 'reject', note: '私人理由', revision: 1, recordedAt: '', previous: null },
      delivery: { eligible: false, reason: '已拒绝' },
    }],
    complete: true, gaps: [], delivery: { deliverable: true, blockers: [], disclosures: [] },
    freshness: { state: 'current', changedBlocks: 0, label: '当前稿' },
  };
  drafts = open();
});

const ref = ({ key, ledgerRevision, version }: DeliveryDraft) => ({ key, ledgerRevision, version });
const change = (d: DeliveryDraft, action: DeliveryChange) => drafts.changeDeliveryDraft({ ref: ref(d), change: action });
const selected = () => change(drafts.readDeliveryDraft(key), { kind: 'select', id: 'judgment:3', selected: true });
const withTopic = (draft = selected()) => change(draft, { kind: 'edit', id: 'judgment:3', field: 'topic', text: '色彩' });
const reopen = () => { db.close(); db = database(); drafts = open(); return drafts.readDeliveryDraft(key); };

it('reads one projection for three overlapping views, reopens order and split, and never edits or sends a review', () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  const original = structuredClone(source);
  const chapter = { ...key, view: 'chapter', audience: 'editorial' } as const;
  const proof = { ...chapter, view: 'proof' } as const;
  const byChapter = drafts.readDeliveryDraft(chapter);
  expect(byChapter.points.map(p => p.members[0]!.location)).toEqual(['第1段', '第2段', '第2段', '第3段', '第4段']);
  expect(byChapter.points.find(p => p.id === 'member:2')!.paragraphs[1]!.generated).toBe('编辑部备注');
  expect(drafts.readDeliveryDraft(proof).points.map(p => p.id)).toEqual(['member:4', 'member:2']);
  const first = selected();
  expect(first.points[0]!.id).toBe('judgment:3');
  const moved = change(first, { kind: 'move', id: 'judgment:3', direction: 1 });
  const merged = change(moved, { kind: 'merge', ids: ['judgment:2', 'judgment:3'] });
  expect(reopen()).toEqual(merged);
  const split = change(merged, { kind: 'split', id: merged.points[1]!.id });
  expect(split.points).toEqual(moved.points);
  expect(change(split, { kind: 'undo' }).points).toEqual(merged.points);
  expect(drafts.readDeliveryDraft(chapter)).toEqual(byChapter);
  expect(drafts.readDeliveryDraft({ ...key, audience: 'editorial' }).version).toBe(0);
  expect(source).toEqual(original);
  expect(fetch).not.toHaveBeenCalled();
});

it('refuses concurrent edits and requires a choice on each locked passage after a new ledger revision', () => {
  const original = selected();
  const edited = change(original, { kind: 'edit', id: 'judgment:3', field: 'question', text: '手改问题' });
  expect(() => change(original, { kind: 'undo' })).toThrow(expect.objectContaining({ code: 'DELIVERY_CONFLICT' }));
  const previous = source;
  source = { ...source, revision: 2, latestRevision: 2, judgments: source.judgments.map(j =>
    j.judgmentKey === '3' ? { ...j, outwardWording: '新建议' } : j) };
  const stale = reopen();
  expect(stale.comparison[0]).toMatchObject({ generated: '讨论花园的色彩', handEdit: '手改问题', proposal: '新建议' });
  expect(() => drafts.previewAuthorOutline(ref(edited))).toThrow(expect.objectContaining({ code: 'DELIVERY_LEDGER_STALE' }));
  expect(() => change(stale, { kind: 'refresh', ledgerRevision: 2, choices: [] })).toThrow(/逐段/);
  expect(reopen()).toEqual(stale);
  const refreshed = change(stale, { kind: 'refresh', ledgerRevision: 2, choices: [
    { id: 'judgment:3', field: 'question', use: 'hand' },
  ] });
  expect(reopen().points[0]!.paragraphs[1]).toMatchObject({ generated: '新建议', handEdit: '手改问题' });
  expect(drafts.previewAuthorOutline(ref(withTopic(refreshed))).paragraphs.join('')).toContain('手改问题');
  source = previous;
  expect(() => drafts.readDeliveryDraft(key)).toThrow(expect.objectContaining({ code: 'DELIVERY_LEDGER_STALE' }));
});

it('lists unfinished work separately from pending evidence and refuses unpersisted, old and foreign sources', () => {
  const saved = selected();
  const valid = source;
  source = { ...valid, checks: source.checks.slice(1), gaps: [{ checkId: 'local-text-check', checkLabel: '确定性检查',
    startPosition: 1, endPosition: 2, chapterTitles: ['第一章'], reason: '未完成', state: 'unfinished',
    resume: 'continue-run', resumeLabel: '续审' }] };
  expect(drafts.inspectDelivery(key).gaps.join('')).toContain('第一章');
  expect(() => drafts.previewAuthorOutline(ref(saved))).toThrow(expect.objectContaining({ code: 'DELIVERY_GAPS' }));
  source = { ...valid, revision: 0, latestRevision: 0 };
  expect(() => drafts.inspectDelivery(key)).toThrow(expect.objectContaining({ code: 'DELIVERY_LEDGER_STALE' }));
  source = { ...valid, freshness: { state: 'manuscript-changed', label: '已改稿', changedBlocks: 1 } };
  expect(drafts.readDeliveryDraft(key).status.current).toBe(false);
  expect(() => change(saved, { kind: 'undo' })).toThrow(expect.objectContaining({ code: 'DELIVERY_MANUSCRIPT_STALE' }));
  source = valid;
  for (const scope of [{ bookId: randomUUID() }, { revisionId: randomUUID() }, { runId: randomUUID() }]) {
    expect(() => drafts.readDeliveryDraft({ ...key, ...scope })).toThrow(expect.objectContaining({ code: 'DELIVERY_SCOPE_MISMATCH' }));
  }
  expect(drafts.previewAuthorOutline(ref(withTopic(saved))).pending).toEqual(['事实核查']);
});

it('requires primary evidence and explicit outward wording, never substituting a claim or paragraph context', () => {
  const initial = drafts.readDeliveryDraft(key);
  expect(() => drafts.previewAuthorOutline(ref(initial))).toThrow(expect.objectContaining({ code: 'DELIVERY_EMPTY' }));
  expect(() => change(initial, { kind: 'select', id: 'judgment:4', selected: true })).toThrow(/拒绝/);
  source = { ...source, judgments: [judgment(1, null), { ...judgment(2, '内容'),
    primaryAnchors: [{ ...anchor(2), state: 'context', text: null, fromGrapheme: null, toGrapheme: null,
      quotation: { level: 'context', reason: 'not-in-text', context: '仅上下文' } }] }] };
  expect(() => change(initial, { kind: 'excerpt', memberId: 'judgment:2', include: true })).toThrow(/主依据/);
  expect(() => change(initial, { kind: 'select', id: 'judgment:2', selected: true })).toThrow(/主依据/);
  const blank = change(initial, { kind: 'select', id: 'judgment:1', selected: true });
  expect(() => drafts.previewAuthorOutline(ref(blank))).toThrow(expect.objectContaining({ code: 'DELIVERY_WORDING_MISSING' }));
  const filled = change(blank, { kind: 'edit', id: 'judgment:1', field: 'topic', text: '仅供讨论' });
  expect(filled.points[0]!.members[0]!.check).toMatchObject({ state: 'draft', missing: ['想请教的问题'] });
  expect(() => drafts.previewAuthorOutline(ref(filled))).toThrow(/想请教的问题/);
  const done = change(filled, { kind: 'edit', id: 'judgment:1', field: 'question', text: '这里是否留白？' });
  expect(drafts.previewAuthorOutline(ref(done)).paragraphs).toEqual(['作者讨论提纲', '讨论点：仅供讨论', '想请教的问题：这里是否留白？', '位置：第1段']);
});

it('keeps possible places and missing blocks out of author selections until the quotation is settled', () => {
  const original = source;
  const candidates: ReviewLedgerAnchor = { ...anchor(3), state: 'candidates', quotation: {
    level: 'candidates', reason: 'repeated', places: [{ position: 3, occurrence: 1 }, { position: 3, occurrence: 2 }],
  } };
  const missing: ReviewLedgerAnchor = { state: 'unlocated', blockId: null, position: null, fromGrapheme: null,
    toGrapheme: null, text: null, quotation: { level: 'unlocated', reason: 'block-missing' } };
  for (const primary of [candidates, missing]) {
    source = { ...original, judgments: [{ ...judgment(3, '待查'), primaryAnchors: [primary] }] };
    const draft = drafts.readDeliveryDraft(key);
    expect(draft.points[0]!.members[0]).toMatchObject({ verifiedExcerpt: null,
      excerptReason: expect.stringContaining(primary === candidates ? '第 3 段第 1、2 处' : '找不到这一段') });
    expect(() => change(draft, { kind: 'excerpt', memberId: 'judgment:3', include: true }))
      .toThrow(expect.objectContaining({ code: 'DELIVERY_EXCERPT_UNVERIFIED' }));
    expect(() => selected()).toThrow(expect.objectContaining({ code: 'DELIVERY_MEMBER_BLOCKED' }));
  }
  source = original;
  expect(selected().points[0]!.members[0]!.verifiedExcerpt).toBe('小径');
});

it('uses a native choice once, checks every DOCX part against the preview, and records delivery separately', async () => {
  const one = change(withTopic(), { kind: 'excerpt', memberId: 'judgment:3', include: true });
  const two = change(one, { kind: 'select', id: 'judgment:1', selected: true });
  const edited = change(two, { kind: 'edit', id: 'judgment:1', field: 'topic', text: '花园 & <风景>\n保留“原色”' });
  const draft = change(edited, { kind: 'edit', id: 'judgment:1', field: 'question', text: '保留原色吗？' });
  const preview = drafts.previewAuthorOutline(ref(draft));
  const path = join(roots.inputRoot, '讨论.docx');
  const save = vi.fn(async () => path);
  const receipt = await chooseAuthorOutlineExport(preview, {
    requireCurrentBook: id => expect(id).toBe(book.bookId), chooseExportDestination: save,
    exportAuthorOutline: (input, destination) => drafts.exportAuthorOutline(input, destination),
  });
  expect(save).toHaveBeenCalledExactlyOnceWith('作者讨论提纲.docx', 'docx');
  if (receipt.outcome === 'cancelled') throw new Error('unexpected cancellation');
  expect(receipt).toMatchObject({ outcome: 'created', deliveredAt: null, version: draft.version });
  const bytes = await readFile(path);
  const parts = unzipSync(bytes);
  expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml',
    'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']);
  expect(Object.values(parts).map(p => strFromU8(p)).join('')).not.toMatch(
    /内部分析|风险暗记|未选条目|编辑部备注|拒绝史|私人理由|湖面|山坡|事实核查|<w:(?:ins|del|vanish|comment)|TargetMode="External"/);
  expect(strFromU8(parts['word/document.xml']!)).toContain('花园 &amp; &lt;风景&gt;');
  expect(preview.paragraphs).toEqual(['作者讨论提纲', '讨论点：色彩', '想请教的问题：讨论花园的色彩', '原文：小径', '位置：第3段',
    '讨论点：花园 & <风景>', '保留“原色”', '想请教的问题：保留原色吗？', '位置：第1段']);
  verifyAuthorOutline(bytes, preview.paragraphs);
  expect(reopen().exports).toEqual([receipt]);
  expect(() => drafts.recordAuthorDelivery({ key, exportId: randomUUID() })).toThrow(/成功导出/);
  const delivered = drafts.recordAuthorDelivery({ key, exportId: receipt.exportId });
  expect(delivered.deliveredAt).toBeTruthy();
  expect(reopen().exports).toEqual([delivered]);
  expect((await drafts.exportAuthorOutline(preview, path)).outcome).toBe('replaced');
});

it('does not write on cancellation, stale preview or lost authority, and permits a fresh retry', async () => {
  const draft = withTopic();
  const preview = drafts.previewAuthorOutline(ref(draft));
  const target = join(roots.inputRoot, '授权.docx');
  const noAction = vi.fn();
  expect(await chooseAuthorOutlineExport(preview, { requireCurrentBook: () => {}, chooseExportDestination: async () => undefined,
    exportAuthorOutline: noAction })).toEqual({ outcome: 'cancelled' });
  expect(noAction).not.toHaveBeenCalled();
  denied = 'export';
  await expect(drafts.exportAuthorOutline(preview, target)).rejects.toMatchObject({ code: 'EXPORT_POLICY_UNAVAILABLE' });
  denied = 'author';
  expect(() => drafts.previewAuthorOutline(ref(draft))).toThrow(expect.objectContaining({ code: 'DELIVERY_NOT_ALLOWED' }));
  denied = null;
  await expect(drafts.exportAuthorOutline({ ...preview, digest: 'stale' }, target)).rejects.toMatchObject({ code: 'DELIVERY_PREVIEW_STALE' });
  await expect(drafts.exportAuthorOutline(preview, join(roots.dataRoot, '作者.docx'))).rejects.toMatchObject({ code: 'EXPORT_DESTINATION_INVALID' });
  expect(await readdir(roots.inputRoot)).not.toContain('授权.docx');
  expect(reopen().exports).toEqual([]);
  expect((await drafts.exportAuthorOutline(preview, target)).outcome).toBe('created');
  const parts = unzipSync(await readFile(target));
  for (const name of ['word/comments.xml', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/document.xml']) {
    const tampered = zipSync({ ...parts, [name]: strToU8('<w:vanish/>') }, { mtime: fixedArchiveTime() });
    expect(() => verifyAuthorOutline(tampered, preview.paragraphs)).toThrow(expect.objectContaining({ code: 'DELIVERY_DOCX_INVALID' }));
  }
  expect(() => verifyAuthorOutline(new Uint8Array(1), preview.paragraphs)).toThrow(/损坏/);
});

it('stops a corrupt writer before approval, refuses a changed basis and permits a clean export after recovery', async () => {
  const draft = withTopic();
  const preview = drafts.previewAuthorOutline(ref(draft));
  const target = join(roots.inputRoot, '重新核对.docx');
  const good = source;
  source = { ...source, judgments: source.judgments.map(j => j.judgmentKey !== '3' ? j : {
    ...j, recheck: [{ cause: 'source-withdrawn', detail: '来源已撤回', recovery: '请改用其他来源。' }],
  }) };
  await expect(drafts.exportAuthorOutline(preview, target)).rejects.toMatchObject({ code: 'DELIVERY_MEMBER_BLOCKED' });
  source = good;
  vi.spyOn(docx, 'freshBodyPackage').mockReturnValueOnce(new Uint8Array([0]));
  await expect(drafts.exportAuthorOutline(preview, target)).rejects.toMatchObject({ code: 'DELIVERY_DOCX_INVALID' });
  expect(await readdir(roots.inputRoot)).not.toContain('重新核对.docx');
  expect(reopen().exports).toHaveLength(0);
  expect((await drafts.exportAuthorOutline(preview, target)).outcome).toBe('created');
});

function mount(choose: () => Promise<string | undefined>, resume?: Pick<DeliveryKey, 'view' | 'audience'>,
  changeDeliveryDraft: DeliveryDraftApi['changeDeliveryDraft'] = async input => drafts.changeDeliveryDraft(input)) {
  const root = miniDocument.body;
  const surface = mountDeliveryDrafts({
    ...(resume && { resume }),
    root: root as unknown as HTMLElement, scope: { bookId: key.bookId, revisionId: key.revisionId, runId: key.runId },
    errorMessage: error => (error as Error).message,
    api: {
      inspectDelivery: async s => drafts.inspectDelivery(s),
      readDeliveryDraft: async k => drafts.readDeliveryDraft(k),
      changeDeliveryDraft,
      previewAuthorOutline: async input => drafts.previewAuthorOutline(input),
      chooseAuthorOutlineExport: input => chooseAuthorOutlineExport(input, {
        requireCurrentBook: id => expect(id).toBe(book.bookId), chooseExportDestination: choose,
        exportAuthorOutline: (i, path) => drafts.exportAuthorOutline(i, path),
      }),
      recordAuthorDelivery: async input => drafts.recordAuthorDelivery(input),
    },
  });
  const button = (label: string) => root.querySelectorAll('button').find(b => b.textContent === label)!;
  const click = async (label: string) => {
    button(label).click();
    await vi.waitFor(() => expect((root.querySelector('section') as unknown as HTMLElement).inert).toBe(false), { interval: 2 });
  };
  return { root, surface, click, button };
}

it('lets the editor leave a failed first inspection and protects input and pending saves after retry', async () => {
  const uninstall = installMiniDom();
  try {
    denied = 'read';
    const gate = Promise.withResolvers<void>();
    const { root, surface, click } = mount(async () => undefined, undefined, async input => {
      await gate.promise;
      return drafts.changeDeliveryDraft(input);
    });
    expect(await surface.ready).toBe(false);
    expect(surface.place()).toBeUndefined();
    expect(await surface.flush()).toBe(true);
    expect(root.textContent).toContain('当前权限不足');
    denied = null;
    await click('重试');
    await click('初审提纲');
    await click('作者');
    const input = root.querySelector('textarea')!;
    input.dispatchEvent({ type: 'compositionstart' });
    expect(await surface.flush()).toBe(false);
    input.value = '重试后手改';
    input.dispatchEvent({ type: 'input' });
    input.dispatchEvent({ type: 'compositionend' });
    const saving = surface.flush();
    expect(await surface.flush()).toBe(false);
    expect(drafts.readDeliveryDraft(key).version).toBe(0);
    gate.resolve();
    expect(await saving).toBe(true);
    expect(drafts.readDeliveryDraft(key).points[0]!.paragraphs[0]!.handEdit).toBe('重试后手改');
    expect(await surface.flush()).toBe(true);
    surface.destroy();
  } finally { uninstall(); }
});

it('drives the renderer through gaps, IME editing, denial, cancellation, native save and separate delivery', async () => {
  const uninstall = installMiniDom();
  try {
    const good = source;
    source = { ...source, complete: false, delivery: { deliverable: false, blockers: ['缺第一章'], disclosures: [] } };
    const path = join(roots.inputRoot, '界面另存.docx');
    const { root, surface, click, button } = mount(vi.fn(async () => path as string | undefined).mockResolvedValueOnce(undefined));
    await surface.ready;
    expect(root.textContent).toContain('缺第一章');
    expect(button('初审提纲')).toBeUndefined();
    source = good;
    await click('重新读取');
    await click('初审提纲');
    await click('作者');
    const text = root.querySelector('textarea')!;
    text.dispatchEvent({ type: 'compositionstart' });
    text.value = '讨论开头的线索';
    text.dispatchEvent({ type: 'input' });
    text.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true });
    expect(drafts.readDeliveryDraft(key).version).toBe(0);
    text.dispatchEvent({ type: 'compositionend' });
    await click('保存草稿');
    expect(root.textContent).toContain('手改已保护');
    const box = root.querySelector('input')!;
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    await vi.waitFor(() => expect(reopen().version).toBe(2));
    denied = 'export';
    await click('预览作者提纲');
    expect(root.textContent).toContain('导出不可用');
    expect(button('另存为 DOCX…')).toBeUndefined();
    denied = null;
    await click('预览作者提纲');
    expect(root.querySelector('[data-outline-preview]')!.textContent).toContain('讨论开头的线索');
    await click('另存为 DOCX…');
    expect(root.textContent).toContain('已取消');
    await click('另存为 DOCX…');
    expect(strFromU8(unzipSync(await readFile(path))['word/document.xml']!)).toContain('讨论开头的线索');
    await click('记录已送达作者');
    expect(reopen().exports[0]!.deliveredAt).toBeTruthy();
    surface.destroy();
  } finally { uninstall(); }
});

it('keeps a conflicting input visible alongside the saved words without overwriting either', async () => {
  const uninstall = installMiniDom();
  try {
    const { surface, click, root } = mount(async () => undefined);
    await surface.ready;
    await click('作者');
    await click('初审提纲');
    const input = root.querySelector('textarea')!;
    input.value = '本次输入';
    input.dispatchEvent({ type: 'input' });
    change(drafts.readDeliveryDraft(key), { kind: 'edit', id: 'judgment:3', field: 'topic', text: '另一份手改' });
    await click('保存草稿');
    expect(root.textContent).toContain('未覆盖');
    expect(await surface.flush()).toBe(false);
    await click('读取新版并保留输入');
    expect(root.querySelector('aside textarea')!.value).toBe('本次输入');
    expect(root.querySelector('article textarea')!.value).toBe('另一份手改');
    expect(reopen().points[0]!.paragraphs[0]!.handEdit).toBe('另一份手改');
    expect(await surface.flush()).toBe(false);
    await click('关闭对照');
    expect(await surface.flush()).toBe(true);
    surface.destroy();
  } finally { uninstall(); }
});

it('returns only the opened place, preserves it after a refused switch and resumes it for this review', async () => {
  const uninstall = installMiniDom();
  try {
    const { surface, click } = mount(async () => undefined);
    expect(surface.place()).toBeUndefined();
    await surface.ready;
    await click('初审提纲');
    expect(surface.place()).toBeUndefined();
    await click('作者');
    const place = surface.place();
    expect(place).toEqual({ view: 'outline', audience: 'author' });
    denied = 'editorial';
    await click('编辑部');
    expect(surface.place()).toEqual(place);
    expect(await surface.flush()).toBe(true);
    surface.destroy();
    expect(surface.place()).toBeUndefined();
    const reopened = mount(async () => undefined, place);
    await reopened.surface.ready;
    expect(reopened.surface.place()).toEqual(place);
    reopened.surface.destroy();
  } finally { uninstall(); }
});

it('uses K05 on the existing three views and omits a chapter item whose actual text differs', () => {
  const internal = { ...key, audience: 'editorial' } as const;
  const outline = drafts.readDeliveryDraft(internal);
  expect(outline.template?.templateId).toBe('T-INITIAL-INTERNAL');
  expect(outline.points[0]!.members[0]!.check).toMatchObject({ state: 'draft', missing: ['前提', '最强反例', '下一步'] });
  const proof = drafts.readDeliveryDraft({ ...internal, view: 'proof' });
  expect(proof.template?.templateId).toBe('T-PROOF-INTERNAL');
  expect(proof.points.map(p => p.members[0]!.check?.fields[0]?.value)).toEqual(['机械项', '例外']);
  expect(() => drafts.readDeliveryDraft({ ...key, view: 'proof' })).toThrow(/受众模板/);
  source = { ...source, members: [{ ...member(2, false), anchor: { ...anchor(2), text: '误引' } }] };
  const chapter = drafts.readDeliveryDraft({ ...internal, view: 'chapter' });
  expect(chapter.template?.templateId).toBe('T-CHAPTER-INTERNAL');
  const omitted = chapter.points.find(p => p.id === 'member:2')!.members[0]!;
  expect(omitted.check).toMatchObject({ state: 'omitted', fields: [] });
  expect(omitted.verifiedExcerpt).toBeNull();
  expect(drafts.readDeliveryDraft({ ...key, view: 'chapter' }).template?.templateId).toBe('T-CHAPTER-AUTHOR');
});

it('rejects copied ledger analysis before writing and exports only the corrected, program-checked text', async () => {
  const privateText = '这部分的叙述节奏需要内部复盘';
  source = { ...source, judgments: source.judgments.map(j => ({ ...j, risk: privateText })) };
  const quoted = change(withTopic(), { kind: 'excerpt', memberId: 'judgment:3', include: true });
  const old = drafts.previewAuthorOutline(ref(quoted));
  const path = join(roots.inputRoot, '模板核对.docx');
  const copied = change(quoted, { kind: 'edit', id: 'judgment:3', field: 'request', text: '请看' + privateText });
  expect(copied.points[0]!.members[0]!.check).toMatchObject({ state: 'refused', fields: [], refusals: [{ code: 'INTERNAL_TEXT' }] });
  await expect(drafts.exportAuthorOutline({ ref: ref(copied), digest: old.digest }, path))
    .rejects.toMatchObject({ code: 'DELIVERY_TEMPLATE_REFUSED' });
  expect(reopen().exports).toHaveLength(0);
  expect(await readdir(roots.inputRoot)).not.toContain('模板核对.docx');
  const clean = change(copied, { kind: 'edit', id: 'judgment:3', field: 'request', text: '请确认叙述节奏。' });
  const preview = drafts.previewAuthorOutline(ref(clean));
  expect((await drafts.exportAuthorOutline(preview, path)).outcome).toBe('created');
  const bytes = await readFile(path);
  verifyAuthorOutline(bytes, preview.paragraphs);
  const parts = unzipSync(bytes);
  expect(strFromU8(parts['word/document.xml']!)).toContain('原文：小径');
  expect(Object.values(parts).map(p => strFromU8(p)).join('')).not.toContain(privateText);
});

it('reads the frozen draft and receipt with K05 absent after restart but refuses another export (#1997)', async () => {
  const draft = withTopic();
  const preview = drafts.previewAuthorOutline(ref(draft));
  const target = join(roots.inputRoot, '合成交付记录.docx');
  const receipt = await drafts.exportAuthorOutline(preview, target);
  const before = await readFile(target);
  const full = catalogue.embeddedCatalogue();
  vi.spyOn(catalogue, 'embeddedCatalogue').mockReturnValue({ ...full, groups: full.groups.filter(g => g.groupId !== 'K05') });
  const stored = reopen();
  expect(stored.points.map(p => [p.id, p.selected, p.paragraphs])).toEqual(draft.points.map(p => [p.id, p.selected, p.paragraphs]));
  expect(stored.template).toBeUndefined();
  expect(stored.exports).toEqual([receipt]);
  expect(stored.status.contentGaps).toContainEqual(expect.objectContaining({ groupId: 'K05', code: 'FILE_MISSING' }));
  await expect(drafts.exportAuthorOutline(preview, target)).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_UNAVAILABLE' });
  expect((await readFile(target)).equals(before)).toBe(true);
  expect(reopen().exports).toEqual([receipt]);
});

it('rechecks the saved pin after restart and holds the original file when the template is disabled or withdrawn', async () => {
  const draft = withTopic();
  const preview = drafts.previewAuthorOutline(ref(draft));
  const target = join(roots.inputRoot, '撤回测试.docx');
  const group = { groupId: 'K05', version: 1, ruleId: null, reason: '合成验证' } as const;
  const content = new EditorialContentService(db);
  const off = content.choose({ ...group, bookId: key.bookId, action: 'disable', expectedSequence: content.inspect(key.bookId).sequence });
  expect(reopen().status.gaps.join('')).toContain('没有启用');
  await expect(drafts.exportAuthorOutline(preview, target)).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_UNAVAILABLE' });
  const current = new EditorialContentService(db);
  const restored = current.choose({ ...group, bookId: key.bookId, action: 'enable', expectedSequence: off.sequence });
  expect((await drafts.exportAuthorOutline(preview, target)).outcome).toBe('created');
  const original = await readFile(target);
  db.exec('SAVEPOINT withdrawal');
  try {
    current.choose({ ...group, bookId: null, action: 'withdraw', expectedSequence: restored.sequence });
    expect(drafts.inspectDelivery(key).contentGaps).toMatchObject([{ groupId: 'K05', code: 'WITHDRAWN' }]);
    await expect(drafts.exportAuthorOutline(preview, target)).rejects.toMatchObject({
      code: 'EDITORIAL_CONTENT_UNAVAILABLE', gaps: [{ groupId: 'K05', code: 'WITHDRAWN' }],
    });
    expect(drafts.readDeliveryDraft(key).exports).toHaveLength(1);
    expect((await readFile(target)).equals(original)).toBe(true);
  } finally { db.exec('ROLLBACK TO withdrawal; RELEASE withdrawal'); }
});
