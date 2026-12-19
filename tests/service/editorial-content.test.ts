import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../../src/service/analysis/canonical.js';
import { graphemeCount } from '../../src/service/analysis/factual-review-contract.js';
import type { RetainedEvidence } from '../../src/service/analysis/factual-review-evidence.js';
import * as definitions from '../../src/service/editorial-content/catalogue.js';
import { contentDigest, embeddedCarrier, embeddedCatalogue, readContentCatalogue, type ContentCatalogue } from '../../src/service/editorial-content/catalogue.js';
import { EditorialContentError, EditorialContentService, type MechanicalContext } from '../../src/service/editorial-content/service.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { ResearchEvidenceLedger } from '../../src/service/research-evidence.js';
import { ReviewRunDriver, type ReviewRunExecutionOwner } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { ContentAnchor, RevealCandidate } from '../../src/shared/protocol/editorial-content.js';
import type { StandardTableRow } from '../../src/shared/protocol/standard-tables.js';
import { asEarlierRevision } from '../support/earlier-revision.js';
import { importSample1Book } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Issue #1882: the built-in content against a real store. Exact admitted sample1 with tester-authored paragraphs, no provider.
type Book = Awaited<ReturnType<typeof importSample1Book>>;
const CONTEXT: MechanicalContext = { register: 'light', speakers: [], exceptions: [], keptPassages: [], bookTerms: [], existingFindings: [], verseBlockIds: [] };
let roots: ServiceTestRoots;
let store: EditorialStore | undefined;
let db: DatabaseSync | undefined;
beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-editorial-content-');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('the built-in content sent a request'); }));
});
afterEach(async () => {
  try { expect(fetch).not.toHaveBeenCalled(); } finally { db?.close(); db = undefined; store?.close(); store = undefined; vi.unstubAllGlobals(); await roots.dispose(); }
});
const database = (): DatabaseSync => new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
async function openBook(): Promise<{ book: Book; content: EditorialContentService }> {
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const book = await importSample1Book(store, roots.codeRoot, '内置内容公开样书');
  db = database();
  return { book, content: new EditorialContentService(db) };
}
/** Replace the nth body paragraph through the editor's own path; returns its block. */
function write(book: Book, nth: number, text: string): string {
  const window = store!.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const block = window.blocks.filter((item) => item.kind === 'paragraph')[nth]!;
  store!.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId, blockId: block.blockId,
    windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: graphemeCount(block.text), insertText: text });
  return block.blockId;
}
const anchor = (blockId: string, text: string, quote: string): ContentAnchor => {
  const fromGrapheme = graphemeCount(text.slice(0, text.indexOf(quote)));
  return { blockId, fromGrapheme, toGrapheme: fromGrapheme + graphemeCount(quote), quote };
};
/** What this connection has written so far, with the working text as it stands. */
const manuscript = (): string => JSON.stringify([db!.prepare('SELECT total_changes() AS n').get(), db!.prepare('SELECT block_id, digest, text FROM working_blocks ORDER BY order_key').all()]);
const refusal = (run: () => unknown): EditorialContentError => { try { run(); } catch (error) { if (error instanceof EditorialContentError) return error; throw error; } throw new Error('expected a refusal'); };

describe('K02 on the working text of a Book', () => {
  it('previews, confirms and returns a batch to preview when the text, a lock or an exception moves', async () => {
    const { book, content } = await openBook();
    const first = write(book, 0, '桌上放着苹果、、梨和桃。');
    const second = write(book, 1, '箱里装着笔、、纸、尺子。');
    const pin = content.freeze(book.bookId);
    const before = manuscript();
    const scan = await content.scanMechanical(pin, book.branchId, CONTEXT);
    const batch = scan.items.filter((item) => item.handling === 'batch');
    expect(batch.map((item) => [item.anchor.blockId, item.anchor.quote, item.proposed])).toEqual([[first, '、、', '、'], [second, '、、', '、']]);
    const ids = batch.map((item) => item.itemId);
    const recheck = (context: Partial<MechanicalContext> = {}, chosen = ids) => content.recheckMechanical(pin, book.bookId, book.branchId, { ...CONTEXT, ...context }, chosen);
    // Inside the writer's own transaction, and for one deselected item.
    db!.exec('BEGIN IMMEDIATE');
    expect(recheck()).toMatchObject({ state: 'confirmed', edits: [{ itemId: ids[0], proposed: '、', ruleId: 'PUNC-01', ruleVersion: 1 }, { itemId: ids[1] }] });
    db!.exec('ROLLBACK');
    expect(recheck({}, [ids[1]!]).edits.map((edit) => edit.anchor.blockId)).toEqual([second]);
    expect(recheck({}, [...ids, 'f'.repeat(64)])).toMatchObject({ state: 'back-to-preview', edits: [], changes: [{ code: 'ITEM_GONE' }] });
    expect(recheck({}, [])).toMatchObject({ state: 'back-to-preview', changes: [{ code: 'NOTHING_CHOSEN' }] });
    expect(recheck({ register: null })).toMatchObject({ state: 'back-to-preview', edits: [], changes: [{ code: 'NOT_FOR_BATCH' }, { code: 'NOT_FOR_BATCH' }] });
    expect(recheck({ keptPassages: [{ ...batch[0]!.anchor, decisionId: 'd' }] })).toMatchObject({ state: 'back-to-preview', edits: [], changes: [{ itemId: ids[0], code: 'NOT_FOR_BATCH' }] });
    expect(manuscript()).toBe(before);
    const locks = { manuscriptId: book.manuscriptId, branchId: book.branchId };
    store!.setAiEditLocks({ ...locks, targets: [{ kind: 'block', blockId: first }], locked: true, expectedLocksDigest: store!.inspectAiEditLocks(locks).digest });
    expect(recheck()).toMatchObject({ state: 'back-to-preview', edits: [], changes: [{ itemId: ids[0], code: 'NOT_FOR_BATCH' }] });
    store!.setAiEditLocks({ ...locks, targets: [{ kind: 'block', blockId: first }], locked: false, expectedLocksDigest: store!.inspectAiEditLocks(locks).digest });
    expect(recheck().state).toBe('confirmed');
    write(book, 1, '箱里装着笔、、墨、尺子。');
    expect(recheck()).toMatchObject({ state: 'back-to-preview', edits: [], changes: [{ itemId: ids[1], code: 'ITEM_GONE' }] });
  });

  it('runs the form check on the house’s own table only, and adds to the finding the registered check already shows', async () => {
    const { book, content } = await openBook();
    const text = '这里写作合成词型，也写作按纳。';
    const target = write(book, 0, text);
    const pin = content.freeze(book.bookId);
    const form = async (context = CONTEXT) => { const scan = await content.scanMechanical(pin, book.branchId, context); return { rule: scan.rules.find((rule) => rule.ruleId === 'FORM-01')!, items: scan.items.filter((item) => item.ruleId === 'FORM-01') }; };
    // The shipped tables stay in use by the registered check and are not taken as cleared for this one.
    expect(await form()).toMatchObject({ rule: { state: 'not-run', gaps: [{ code: 'TABLE_RIGHTS_MISSING' }, { code: 'TABLE_RIGHTS_MISSING' }] }, items: [] });
    const row: StandardTableRow = { recommended: '合成词形', discouraged: ['合成词型'], rank: null, condition: null, source: null, strength: 'house', status: 'applied', reviewNote: null, sourceText: null };
    const table = await store!.standardTables.saveStandardTable({ name: '本社合成词表', kind: 'word-forms', versionLabel: '2026年合成版', sourceDescription: '测试编写', entries: [row] });
    expect(await form()).toMatchObject({ rule: { state: 'checked' }, items: [{ anchor: { blockId: target, quote: '合成词型' }, proposed: null, handling: 'advisory', existingFindingId: null, alternatives: [{ form: '合成词形', table: '本社合成词表', edition: '2026年合成版' }] }] });

    // Only the isolated form qualifies for V01. The embedded mention stays advisory.
    const isolatedText = '合成词型。';
    const isolated = write(book, 1, isolatedText);
    const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
    let work = store!.createReviewRunPreparationWork(book.bookId, ['local-text-check'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy, null, [], null, null, null,
      { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [], tables: { characters: false, variantWords: true, houseWordList: null, bookTerms: [], tableIds: [table.table.tableId] } });
    while (!work.done) work = store!.advanceReviewRunPreparationWork(work.workId!);
    const { reviewRunId } = work.projection!.run!;
    store!.authorizeReviewRun(book.bookId, reviewRunId, store!.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: reviewRunId }).start.categoryDigests);
    const noModel: ReviewRunExecutionOwner = { get busy(): boolean { throw new Error('model'); }, admitAndDispatch() { throw new Error('model'); }, whenPlaceFree() { throw new Error('model'); }, whenDone() { throw new Error('model'); } };
    const driver = new ReviewRunDriver(store!.reviewRunDriveSteps, noModel); await driver.drive(reviewRunId); await driver.dispose();
    const findings = store!.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings;
    expect(findings.filter((finding) => finding.blockId === target)).toEqual([]);
    const shown = findings.filter((finding) => finding.blockId === isolated);
    expect(shown.map((finding) => finding.quote)).toEqual(['合成词型']);
    const existingFindings = shown.map((finding) => ({ findingId: finding.findingId, ruleId: 'V01', blockId: finding.blockId, fromGrapheme: finding.fromGrapheme, toGrapheme: finding.toGrapheme }));
    expect((await form({ ...CONTEXT, existingFindings })).items).toMatchObject([
      { existingFindingId: null, anchor: anchor(target, text, '合成词型') },
      { existingFindingId: shown[0]!.findingId, anchor: anchor(isolated, isolatedText, '合成词型') }
    ]);
    store!.standardTables.setStandardTableEnabled({ tableId: table.table.tableId, enabled: false });
    expect((await form()).rule).toMatchObject({ state: 'not-run', gaps: [{ code: 'TABLE_RIGHTS_MISSING' }, { code: 'TABLE_RIGHTS_MISSING' }] });
    for (const entry of store!.standardTables.inspectStandardTables().tables) store!.standardTables.setStandardTableEnabled({ tableId: entry.tableId, enabled: false });
    expect((await form()).rule).toMatchObject({ state: 'not-run', items: 0, gaps: [{ code: 'TABLE_MISSING' }] });
  });
});

describe('K03–K05 read the manuscript and the kept pages themselves', () => {
  it('raises, then asks for review after the premise is edited away', async () => {
    const { book, content } = await openBook();
    const premise = '合成前提写在这里。';
    const a = write(book, 0, premise); const b = write(book, 1, '合成主依据写在这里。');
    const pin = content.freeze(book.bookId);
    expect(content.methods(pin, ['K01', 'K03', 'K04']).map((method) => [method.groupId, method.version, method.steps.length > 0])).toEqual([['K01', 1, true], ['K03', 1, true], ['K04', 1, true]]);
    const candidate: RevealCandidate = { claim: '揭示过早', primary: anchor(b, '合成主依据写在这里。', '合成主依据'), premises: [anchor(a, premise, '合成前提')], readFrom: 'manuscript',
      counterexamples: (['restricted-viewpoint', 'misdirection', 'delayed-revelation'] as const).map((kind) => ({ kind, result: 'answered', reason: '合成理由', anchor: null })), smallestChange: '移后一段', costOfLeaving: '悬念提前消失', authorQuestion: '是否有意提前？' };
    const judgement = content.judgeReveal(pin, book.branchId, candidate);
    expect(judgement.state).toBe('raise');
    expect(content.judgeReveal(pin, book.branchId, { ...candidate, premises: [{ ...candidate.premises[0]!, quote: '摘要里的前提' }] }).state).toBe('pending');
    write(book, 0, '这一段已经改写。');
    expect(content.recheckPremises(book.branchId, judgement)).toMatchObject({ state: 'review', unlocks: false, changed: [{ role: 'premise', reason: 'passage-removed' }] });
    const values = { topic: '开篇', question: '为何在这里揭示？', location: '第2段', verifiedExcerpt: candidate.primary };
    expect(content.checkDeliveryItem(pin, book.branchId, 'T-INITIAL-AUTHOR', values, [candidate.costOfLeaving])).toMatchObject({ state: 'ready', fields: expect.arrayContaining([{ key: 'verifiedExcerpt', label: '原文', value: '合成主依据' }]) });
    expect(content.checkDeliveryItem(pin, book.branchId, 'T-CHAPTER-AUTHOR', { topic: '开篇', request: '请核对', location: '第1段', verifiedExcerpt: candidate.premises[0] }).state).toBe('omitted');
  });

  it('takes a page as read only when this computer kept its full text for this Book', async () => {
    const { book, content } = await openBook();
    const other = await importSample1Book(store!, roots.codeRoot, '另一本公开样书');
    const pin = content.freeze(book.bookId);
    const page = '资料记载，合成塔建成于1950年。';
    const kept = (url: string, captureState: 'full-text' | 'snippet-only'): RetainedEvidence => ({ findingId: null, queryClass: 'uncited', url, sourceTitle: null, capturedAt: '2026-12-15T00:00:00.000Z', captureState, content: page, contentSha256: sha256Hex(page),
      pageSha256: captureState === 'full-text' ? sha256Hex(url) : null, snapshotDigest: null, claim: null as never, alignment: 'unaligned', anchors: [], translation: null, failure: null });
    const [full, snippet] = new ResearchEvidenceLedger(db!).record({ bookId: book.bookId, runRecordId: randomUUID(), unitOrdinal: 1, backendId: null,
      unit: { state: 'completed', searchCalls: 1, retentionFetches: 1, failedRetrievals: 0, findings: [], evidence: [kept('https://example.org/full', 'full-text'), kept('https://example.org/snippet', 'snippet-only')] } });
    const assess = (bookId: string, evidenceId: string) => content.assessClaim(pin, bookId, book.branchId, { anchor: null, context: 'real-world', propositions: [{ propositionId: 'p', statement: '合成塔建于1950年', time: null, place: null,
      evidence: [{ kind: 'page', evidenceId, passage: '合成塔建成于1950年', stance: 'supports' }] }] }).propositions[0]!;
    expect(assess(book.bookId, full!)).toMatchObject({ state: 'supported', evidence: [{ level: 'passage-located', url: 'https://example.org/full' }] });
    expect(assess(book.bookId, snippet!)).toMatchObject({ state: 'unresolved', evidence: [{ level: 'lead' }] });
    expect(assess(other.bookId, full!)).toMatchObject({ state: 'unresolved', evidence: [{ level: 'lead' }] });
    expect(assess(book.bookId, randomUUID())).toMatchObject({ state: 'unresolved', evidence: [{ level: 'lead' }] });
  });
});

describe('the editor’s choices over the content', () => {
  /** A second K02 whose NUM-01 differs, admitted as the next build would carry it. */
  function withSecondVersion(): ContentCatalogue {
    const carrier = structuredClone(embeddedCarrier()) as any;
    const next = structuredClone(carrier.manifest.groups.find((entry: { id: string }) => entry.id === 'K02'));
    next.version = 2; next.files = {};
    for (const name of ['content', 'checks']) {
      const file = structuredClone(carrier.files[`K02/1/${name}.json`]);
      if (name === 'content') { file.rules[3].version = 2; file.rules[3].params.minimumPeers = 4; }
      carrier.files[`K02/2/${name}.json`] = file; next.files[`K02/2/${name}.json`] = contentDigest(file);
    }
    carrier.manifest.groups.push(next);
    return readContentCatalogue(carrier);
  }
  const choice = (over: Record<string, unknown>) => ({ bookId: null, groupId: 'K02' as const, version: 1, ruleId: null, action: 'disable' as const, reason: '测试', expectedSequence: 0, ...over }) as Parameters<EditorialContentService['choose']>[0];
  async function installed(): Promise<Book & { other: string }> {
    const { book } = await openBook();
    const other = await importSample1Book(store!, roots.codeRoot, '另一本公开样书');
    store!.close(); store = undefined;
    return { ...book, other: other.bookId };
  }
  const reopen = (): void => { db!.close(); db = database(); };
  const group = (view: ReturnType<EditorialContentService['inspect']>, id: string) => view.groups.find((entry) => entry.groupId === id)!;

  it('works on its defaults without the relation, and refuses to record a choice it could not keep', async () => {
    const { book, content } = await openBook();
    store!.close(); store = undefined;
    expect(asEarlierRevision(db!, 121)).toContain('editorial_content_events');
    expect(group(content.inspect(null), 'K02')).toMatchObject({ inheritingBookCount: 1 });
    expect(content.inspect(book.bookId).groups.map((entry) => entry.state)).toEqual(['ready', 'ready', 'ready', 'ready', 'ready']);
    expect(refusal(() => content.choose(choice({}))).code).toBe('EDITORIAL_CONTENT_STATE_UNAVAILABLE');
  });

  it('keeps a disabled requirement, its dependants and one Book’s own choice across a restart', async () => {
    const book = await installed();
    let content = new EditorialContentService(db!);
    const pin = content.freeze(book.bookId);
    content.choose(choice({ groupId: 'K01' }));
    expect(refusal(() => content.choose(choice({ groupId: 'K01', action: 'enable' }))).code).toBe('EDITORIAL_CONTENT_STATE_CHANGED');
    content.choose(choice({ groupId: 'K01', action: 'enable', bookId: book.other, expectedSequence: 1 }));
    reopen(); content = new EditorialContentService(db!);
    const view = content.inspect(book.bookId);
    expect(view.groups.map((entry) => [entry.groupId, entry.state, entry.gaps.map((gap) => gap.code)])).toEqual([['K01', 'disabled', ['DISABLED']], ['K02', 'isolated', ['DEPENDENCY_MISSING']], ['K03', 'isolated', ['DEPENDENCY_MISSING']], ['K04', 'ready', []], ['K05', 'isolated', ['DEPENDENCY_MISSING']]]);
    expect(content.inspect(book.other).groups.every((entry) => entry.state === 'ready')).toBe(true);
    const now = content.freeze(book.bookId);
    expect(refusal(() => content.templates(now)).gaps).toMatchObject([{ code: 'DEPENDENCY_MISSING', groupId: 'K05' }]);
    await expect(content.scanMechanical(now, book.branchId, CONTEXT)).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_UNAVAILABLE' });
    expect(content.recheckMechanical(pin, book.bookId, book.branchId, CONTEXT, ['a'.repeat(64)])).toMatchObject({ state: 'back-to-preview', changes: [{ code: 'CONTENT_CHANGED' }] });
    content.choose(choice({ groupId: 'K01', action: 'enable', expectedSequence: 2 }));
    expect(content.checkPin(pin, book.bookId)).toEqual({ state: 'current', changes: [] });
    expect(() => db!.exec('DELETE FROM editorial_content_events')).toThrow(/EDITORIAL_CONTENT_LEDGER_IMMUTABLE/u);
  });

  it('turns one rule off as a gap of its own', async () => {
    const book = await installed();
    const content = new EditorialContentService(db!);
    expect(refusal(() => content.choose(choice({ ruleId: 'PUNC-09' }))).code).toBe('EDITORIAL_CONTENT_RULE_UNKNOWN');
    content.choose(choice({ ruleId: 'PUNC-01', bookId: book.bookId }));
    const scan = await content.scanMechanical(content.freeze(book.bookId), book.branchId, CONTEXT);
    expect(scan.rules.map((rule) => [rule.ruleId, rule.state])).toEqual([['PUNC-01', 'not-run'], ['SPACE-01', 'not-run'], ['FORM-01', 'not-run'], ['NUM-01', 'checked']]);
    expect(content.freeze(book.other).rulesOff).toEqual([]);
  });

  it('isolates a missing edition until an editor explicitly adopts its replacement (#1997)', async () => {
    const book = await installed();
    const catalogue = withSecondVersion();
    const content = new EditorialContentService(db!, catalogue);
    content.choose(choice({ bookId: book.bookId, ruleId: 'NUM-01', action: 'disable' }));
    const old = content.freeze(book.bookId);
    reopen();
    const removed = { ...catalogue, groups: catalogue.groups.filter(g => g.groupId !== 'K02') };
    const missing = vi.spyOn(definitions, 'embeddedCatalogue').mockReturnValue(removed);
    try {
      store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
      expect(store.getManuscriptWindow(book.manuscriptId, book.branchId, null).revisionId).toBe(book.revisionId);
      expect(new EditorialContentService(db!).checkPin(old, book.bookId).changes).toContainEqual(
        expect.objectContaining({ groupId: 'K02', code: 'VERSION_UNAVAILABLE', recheckable: false }));
    } finally {
      store?.close(); store = undefined;
      missing.mockRestore();
    }
    const absent = new EditorialContentService(db!, removed);
    expect(absent.freeze(book.bookId).gaps).toContainEqual(expect.objectContaining({ groupId: 'K02', code: 'FILE_MISSING' }));
    const incomplete = new EditorialContentService(db!, { ...catalogue, groups: catalogue.groups.map(g =>
      g.groupId === 'K02' && g.version === 1 ? { ...g, gaps: [definitions.contentGap('FILE_MISSING', 'K02')] } : g) });
    expect(incomplete.freeze(book.bookId).groups.some(g => g.groupId === 'K02')).toBe(false);
    const next = new EditorialContentService(db!, { ...catalogue, groups: catalogue.groups.filter(g => g.groupId !== 'K02' || g.version !== 1) });
    expect(next.checkPin(old, book.bookId).changes).toContainEqual(expect.objectContaining({ groupId: 'K02', code: 'VERSION_UNAVAILABLE', recheckable: false }));
    expect(next.freeze(book.bookId).groups.some(g => g.groupId === 'K02')).toBe(false);
    expect(next.freeze(book.bookId).gaps).toContainEqual(expect.objectContaining({ groupId: 'K02', code: 'FILE_MISSING' }));
    expect(group(next.inspect(book.other), 'K02')).toMatchObject({ version: 2, state: 'ready' });
    next.choose(choice({ version: 2, action: 'adopt', expectedSequence: 1 }));
    expect(group(next.inspect(book.bookId), 'K02')).toMatchObject({ version: 2, state: 'ready' });
    expect(next.checkPin(old, book.bookId).changes[0]!.recheckable).toBe(false);
  });

  it('takes a new version, unless it would disturb a local choice; then both stand until the editor decides', async () => {
    const book = await installed();
    const catalogue = withSecondVersion();
    const old = new EditorialContentService(db!).freeze(book.bookId);
    const content = new EditorialContentService(db!, catalogue);
    expect(group(content.inspect(null), 'K02')).toMatchObject({ version: 2, state: 'ready', update: null });
    expect(content.checkPin(old, book.bookId)).toMatchObject({ state: 'changed', changes: [{ groupId: 'K02', code: 'VERSION_CHANGED', recheckable: true }] });
    content.choose(choice({ ruleId: 'NUM-01' }));
    expect(group(content.inspect(null), 'K02')).toMatchObject({ version: 1, update: { version: 2, conflicts: ['NUM-01'] } });
    content.choose(choice({ version: 2, action: 'adopt', expectedSequence: 1 }));
    const adopted = group(content.inspect(null), 'K02');
    // The local choice survives the new version.
    expect(adopted).toMatchObject({ version: 2, update: null });
    expect(adopted.rules.find((rule) => rule.ruleId === 'NUM-01')).toMatchObject({ enabled: false, decidedBy: 'house' });
  });

  it('stops a withdrawn version, allows only an eligible one back, and marks what rested on it', async () => {
    const book = await installed();
    const catalogue = withSecondVersion();
    let content = new EditorialContentService(db!, catalogue);
    const pin = content.freeze(book.bookId);
    content.choose(choice({ version: 2, action: 'withdraw' }));
    reopen(); content = new EditorialContentService(db!, catalogue);
    expect(group(content.inspect(null), 'K02')).toMatchObject({ version: 1, state: 'ready' });
    expect(refusal(() => content.choose(choice({ version: 2, action: 'adopt', expectedSequence: 1 }))).code).toBe('EDITORIAL_CONTENT_WITHDRAWN');
    await expect(content.scanMechanical(pin, book.branchId, CONTEXT)).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_UNAVAILABLE', gaps: [{ code: 'WITHDRAWN' }] });
    expect(content.checkPin(pin, book.bookId).changes).toMatchObject([{ groupId: 'K02', code: 'WITHDRAWN', recheckable: false }]);
    content.choose(choice({ action: 'withdraw', expectedSequence: 1 }));
    expect(group(content.inspect(null), 'K02')).toMatchObject({ state: 'withdrawn' });
    // The next program no longer carries the version this task used: its record stays readable and is marked.
    expect(new EditorialContentService(db!, embeddedCatalogue()).checkPin(pin, book.bookId).changes).toMatchObject([{ groupId: 'K02', code: 'VERSION_UNAVAILABLE', recheckable: false }]);
    expect(refusal(() => content.templates({ ...pin, rulesOff: ['DELIVER-01'] })).code).toBe('EDITORIAL_CONTENT_PIN_INVALID');
  });
});
