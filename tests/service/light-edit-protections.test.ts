import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lightEditProtections, readLightEditProtections } from '../../src/service/editorial-content/light-edit-protections.js';
import { EditorialContentService, type MechanicalContext } from '../../src/service/editorial-content/service.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { EditorialStore } from '../../src/service/store.js';
import type { BookTermEntry, LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import type { LightEditScope } from '../../src/shared/protocol/light-edit.js';
import type { JournalEditInput } from '../../src/shared/protocol.js';
import { EMPTY_BOOK_BRIEF, type BookBriefFields } from '../../src/shared/protocol/book-brief.js';
import { graphemeCount } from '../../src/service/analysis/factual-review-contract.js';
import { writeSyntheticDocx } from '../support/synthetic-docx.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Issue #1882 for #1885: what a batch must leave alone, read from a real store and a real imported Word file. Synthetic words only.
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const STYLES = `<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="b"><w:name w:val="正文首行缩进"/><w:basedOn w:val="a"/><w:pPr><w:ind w:firstLine="420"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="c"><w:name w:val="诗行"/><w:basedOn w:val="a"/></w:style>
  <w:style w:type="paragraph" w:styleId="d"><w:name w:val="样式1"/><w:basedOn w:val="a"/></w:style>
  <w:style w:type="paragraph" w:styleId="e"><w:name w:val="样式2"/><w:basedOn w:val="a"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style></w:styles>`;
interface Line { readonly text: string; readonly style?: string; readonly set?: string; readonly after?: string }
const LIST = (name: string): string => `${name}桌上放着苹果、、梨和桃，另有几样点心还没有摆出来。`;
let roots: ServiceTestRoots;
let store: EditorialStore;
let db: DatabaseSync;
let scope: LightEditScope;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-light-edit-protections-'); store = await EditorialStore.open(roots.dataRoot, roots.codeRoot); });
afterEach(async () => { db.close(); store.markCleanShutdown(); store.close(); await roots.dispose(); });

async function book(lines: readonly Line[], options: { readonly terms?: readonly BookTermEntry[]; readonly brief?: Partial<BookBriefFields>; readonly start?: boolean; readonly text?: true; readonly word?: 'suggestions' | 'accepted-baseline' } = {}): Promise<void> {
  const path = join(roots.inputRoot, options.text ? '合成稿.txt' : '合成稿.docx');
  if (options.text) writeFileSync(path, lines.map((line) => line.text).join('\n\n'));
  else {
    const body = lines.map(({ text, style, set, after }) => `<w:p><w:pPr>${style === undefined ? '' : `<w:pStyle w:val="${style}"/>`}${set ?? ''}</w:pPr><w:r>${text.split('\n').map((part) => `<w:t>${part}</w:t>`).join('<w:br/>')}</w:r></w:p>${after ?? ''}`).join('');
    await writeSyntheticDocx(path, { extraEntries: { 'word/document.xml': strToU8(`<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`), 'word/styles.xml': strToU8(STYLES) } });
  }
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: 'new-book', confirmedTitle: '合成稿' }, true,
    options.word && 'retain', options.word && { mode: options.word, learnFromEdits: false, acceptedBaselineConfirmed: options.word === 'accepted-baseline' });
  const commit = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId: randomUUID() });
  if (options.brief !== undefined) store.updateBookBrief({ bookId: commit.bookId, expectedVersion: 0, fields: { ...EMPTY_BOOK_BRIEF, ...options.brief } });
  scope = { bookId: commit.bookId, manuscriptId: commit.manuscriptId, branchId: commit.branchId, revisionId: commit.revisionId, reviewRunId: '' };
  await startReview(options.terms ?? [], options.start ?? true);
  db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
}
/** Start (or only prepare) one local check with this Book's own word list, as the editor does. */
async function startReview(bookTerms: readonly BookTermEntry[], start: boolean): Promise<void> {
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  const localCheck: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
    tables: { characters: false, variantWords: false, houseWordList: null, bookTerms } };
  const whole = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
  let reviewRunId: string;
  if (start) reviewRunId = store.launchReviewRun({ bookId: scope.bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'], scope: whole, localCheck }, policy).projection.run!.reviewRunId;
  else {
    let work = store.createReviewRunPreparationWork(scope.bookId, ['local-text-check'], whole, policy, null, [], null, null, null, localCheck);
    while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
    ({ reviewRunId } = work.projection!.run!);
  }
  scope = { ...scope, reviewRunId, revisionId: store.getManuscriptWindow(scope.manuscriptId, scope.branchId, null).revisionId };
}
const blocks = () => store.getManuscriptWindow(scope.manuscriptId, scope.branchId, null).blocks.filter((block) => block.kind === 'paragraph');
/** Reasons by paragraph order; null where the paragraph stays open to a batch. */
function reasons(): (string | null)[] {
  const reading = readLightEditProtections(db, scope);
  if (reading.state === 'unknown') throw new Error(reading.code);
  return blocks().map((block) => reading.manual.find((item) => item.blockId === block.blockId)?.reason ?? null);
}
async function batch(over: Partial<MechanicalContext> = {}) {
  const content = new EditorialContentService(db);
  const context: MechanicalContext = { register: 'light', keptPassages: [], bookTerms: [], existingFindings: [], ...lightEditProtections(db, scope)!, ...over };
  const scan = await content.scanMechanical(content.freeze(scope.bookId), scope.branchId, context);
  const order = blocks().map((block) => block.blockId);
  return { batch: scan.items.filter((item) => item.handling === 'batch').map((item) => order.indexOf(item.anchor.blockId)), scan, order };
}
function note(nth: number, quote: string, body: string): void {
  const window = store.getManuscriptWindow(scope.manuscriptId, scope.branchId, null); const block = blocks()[nth]!;
  const fromGrapheme = graphemeCount(block.text.slice(0, block.text.indexOf(quote)));
  store.createEditorialMark({ manuscriptId: scope.manuscriptId, branchId: scope.branchId, windowStartBlockId: window.blocks[0]!.blockId, clientMarkId: randomUUID(), baseRevisionId: window.revisionId, expectedJournalSequence: window.journalSequence,
    blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme, toGrapheme: fromGrapheme + graphemeCount(quote), selectedText: quote, kind: 'annotation', highlightColor: null, body, proposedText: null, rationale: null });
}
const unknown = (): string | null => { const reading = readLightEditProtections(db, scope); expect(lightEditProtections(db, scope) === null).toBe(reading.state === 'unknown'); return reading.state === 'unknown' ? reading.code : null; };

describe('who is speaking', () => {
  const SPEECH = [{ text: '合成甲说：“俺晓得这件事，俺明日再去。”' }, { text: '合成乙说：“俺也晓得这件事，后日才有空去看看。”' }, { text: LIST('厅里') }];
  const PERSON: BookTermEntry = { kind: 'person', preferred: '合成甲', variants: ['合成假'] };

  it('takes only the 人名 rows of a check the editor started, never authors, editors, terms or a prepared draft', async () => {
    await book(SPEECH, { terms: [PERSON, { kind: 'term', preferred: '合成术语', variants: ['合成朮语'] }, { kind: 'place', preferred: '合成地', variants: ['合成哋'] }], start: false });
    store.updateBookPeople({ bookId: scope.bookId, expectedVersion: 0, authors: ['合成乙'], editors: ['合成丙'], related: [] });
    expect(readLightEditProtections(db, scope)).toMatchObject({ state: 'known', speakersFrom: null, protections: { speakers: [] } });
    await startReview([PERSON], true);
    expect(readLightEditProtections(db, scope)).toMatchObject({ speakersFrom: scope.reviewRunId, protections: { speakers: [{ name: '合成甲', aliases: ['合成假'] }] } });
    const { scan, order, batch: open } = await batch({ existingFindings: [] });
    expect(open.map((at) => order[at])).toEqual([order[2]]);
    expect(scan.excluded).toEqual([]);
    await startReview([], true);
    expect(lightEditProtections(db, scope)!.speakers).toEqual([]);
  });

  it('keeps speech out of a batch whether its speaker is confirmed or not, and narration open', async () => {
    await book([{ text: '合成甲说：“我要苹果、、梨和桃，别的都不要了。”' }, { text: '有人说：“我要苹果、、梨和桃，别的都不要了。”' }, { text: LIST('厅里') }], { terms: [PERSON] });
    const { batch: open, scan } = await batch();
    expect(open).toEqual([2]);
    expect(scan.excluded.map((item) => item.reason)).toEqual(['quoted', 'quoted']);
  });
});

describe('verse and special layout', () => {
  it('reads the imported file’s own styles and settings, and leaves ordinary lists open', async () => {
    const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表内放着苹果、、梨和桃，另有几样点心还没有摆出来。</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    await book([{ text: LIST('甲处') }, { text: LIST('乙处'), style: 'b' }, { text: LIST('丙处'), style: 'c' }, { text: LIST('丁处'), style: 'e' }, { text: LIST('戊处'), set: '<w:ind w:left="840" w:right="840"/>' },
      { text: LIST('己处'), set: '<w:jc w:val="right"/>', after: table }, { text: '庚处放着苹果、、梨和桃，\n另有几样点心还没有摆出来。' },
      { text: LIST('辛处'), set: '<w:sectPr><w:cols w:num="2"/></w:sectPr>' }, { text: LIST('壬处'), style: 'd' }, { text: '癸处有苹果、、梨和桃', style: 'd' }]);
    // The two-column section reaches back to the start of the file, as Word means it.
    expect(reasons()).toEqual([...Array(9).fill('special-layout'), null, 'layout-unknown']);
  });

  it('opens plain and provably running prose, and holds each special paragraph by itself', async () => {
    await book([{ text: LIST('甲处') }, { text: LIST('乙处'), style: 'b' }, { text: LIST('丙处'), style: 'c' }, { text: LIST('丁处'), style: 'e' }, { text: LIST('戊处'), set: '<w:ind w:left="840"/>' },
      { text: '庚处放着苹果、、梨和桃，\n另有几样点心还没有摆出来。' }, { text: LIST('壬处'), style: 'd' }, { text: '癸处有苹果、、梨和桃', style: 'd' }]);
    expect(reasons()).toEqual([null, null, 'special-layout', 'special-layout', 'special-layout', 'line-breaks', null, 'layout-unknown']);
    expect((await batch()).batch).toEqual([0, 1, 6]);
  });

  it('holds lines of one metre, whatever style they carry', async () => {
    await book([{ text: '合成甲乙丙丁戊，合成己庚辛、、壬癸。合成子丑寅卯辰，合成巳午未申酉。' }, { text: LIST('甲处') }]);
    expect(reasons()).toEqual(['regular-lines', null]);
    expect((await batch()).batch).toEqual([1]);
  });

  it('holds a run of short lines and a matched pair, but not one short list in prose', async () => {
    await book([{ text: LIST('甲处') }, { text: '茶、、水、盐。' }, { text: LIST('乙处') }, { text: '春风、、夜雨、灯。' }, { text: '远山、、近水、桥。' }, { text: LIST('丙处') }, { text: '风、、雨、雪' }, { text: '一夜无声到天明' }, { text: '灯还亮着' }]);
    expect(reasons()).toEqual([null, null, null, 'short-lines', 'short-lines', null, 'short-lines', 'short-lines', 'short-lines']);
    expect((await batch()).batch).toEqual([0, 1, 2, 5]);
  });

  it.each(['suggestions', 'accepted-baseline'] as const)('finds the same paragraphs in a file imported with its tracked changes (%s)', async (word) => {
    const inserted = '<w:p><w:r><w:t>这里原有一句。</w:t></w:r><w:ins w:author="合成" w:date="2026-01-01T00:00:00Z"><w:r><w:t>这里添了一句话，说明前后两处的关系，读来更顺。</w:t></w:r></w:ins></w:p>';
    await book([{ text: LIST('甲处'), after: inserted }, { text: LIST('乙处'), style: 'c' }, { text: LIST('丙处') }], { word });
    const order = blocks().map((block) => block.text.slice(0, 2));
    const found = reasons();
    expect(order.filter((_, at) => found[at] === 'special-layout')).toEqual(['乙处']);
    expect((await batch()).batch.map((at) => order[at])).toEqual(['甲处', '丙处']);
  });

  it('keeps the layout of the words through a split and a merge, and asks a paragraph it cannot trace for proof', async () => {
    await book([{ text: LIST('甲处') }, { text: LIST('乙处') + LIST('丙处'), style: 'c' }, { text: LIST('丁处') }]);
    const edit = (blockId: string, at: number, structure: NonNullable<JournalEditInput['structure']>, to = at): void => {
      const window = store.getManuscriptWindow(scope.manuscriptId, scope.branchId, null); const block = window.blocks.find((item) => item.blockId === blockId)!;
      store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: scope.manuscriptId, branchId: scope.branchId, baseRevisionId: window.revisionId, blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest,
        expectedJournalSequence: window.journalSequence, fromGrapheme: at, toGrapheme: to, insertText: '', structure });
    };
    const [first, verse, last] = blocks();
    edit(verse!.blockId, graphemeCount(LIST('乙处')), { kind: 'split', newBlockId: `blk_${randomUUID().replaceAll('-', '').slice(0, 24)}` });
    await startReview([], true);
    expect(reasons()).toEqual([null, 'special-layout', 'special-layout', null]);
    const piece = blocks()[2]!;
    edit(piece.blockId, graphemeCount(piece.text), { kind: 'merge', mergedBlockId: last!.blockId, mergedBlockDigest: last!.digest });
    await startReview([], true);
    expect(reasons()).toEqual([null, 'special-layout', 'special-layout']);
    expect((await batch()).batch).toEqual([0]);
    expect(blocks()[0]!.blockId).toBe(first!.blockId);
  });

  it('asks the words themselves where a converted file kept no layout', async () => {
    await book([{ text: LIST('甲处') }, { text: '茶、、水、盐' }], { text: true });
    expect(reasons()).toEqual([null, 'layout-unknown']);
    expect((await batch()).batch).toEqual([0]);
  });

  it('follows the editor’s own notes: a kept place exactly, a verse note for its paragraph', async () => {
    await book([{ text: LIST('甲处') }, { text: LIST('乙处') }, { text: LIST('丙处') }, { text: LIST('丁处') }]);
    note(0, '苹果、、梨', '此处停顿是作者有意，保留。'); note(1, '桌上', '这一段其实是唱词'); note(2, '点心', '这里写得很好');
    const reading = readLightEditProtections(db, scope);
    expect(reading).toMatchObject({ state: 'known', protections: { exceptions: [{ ruleId: null, literal: null, speaker: null, range: { blockId: blocks()[0]!.blockId } }], verseBlockIds: [blocks()[1]!.blockId] }, manual: [{ reason: 'editor-note' }] });
    const { batch: open, scan } = await batch();
    expect(open).toEqual([2, 3]);
    expect(scan.items.find((item) => item.anchor.blockId === blocks()[0]!.blockId)).toMatchObject({ handling: 'keep', protection: { because: 'book-exception' } });
  });
});

describe('protection that cannot be established', () => {
  it('closes the Book when 作者风格禁区 reaches beyond dialogue, and not when it speaks of dialogue alone', async () => {
    await book([{ text: LIST('甲处') }], { brief: { protectedStyle: '保留方言对白与有意断句' } });
    expect(readLightEditProtections(db, scope)).toMatchObject({ state: 'unknown', code: 'STYLE_SCOPE_UNCLEAR', message: expect.stringContaining('保留方言对白与有意断句') });
    store.updateBookBrief({ bookId: scope.bookId, expectedVersion: 1, fields: { ...EMPTY_BOOK_BRIEF, protectedStyle: '保留人物方言对白' } });
    // The review is still held to the words it was started under.
    expect(unknown()).toBe('STYLE_SCOPE_UNCLEAR');
    await startReview([], true);
    expect(unknown()).toBeNull();
    expect((await batch()).batch).toEqual([0]);
    store.updateBookBrief({ bookId: scope.bookId, expectedVersion: 2, fields: { ...EMPTY_BOOK_BRIEF, protectedStyle: '全书顿号照原样' } });
    expect(unknown()).toBe('STYLE_SCOPE_UNCLEAR');
  });

  it('refuses another Book and a changed text', async () => {
    await book([{ text: LIST('甲处') }]);
    expect(lightEditProtections(db, { ...scope, bookId: randomUUID() })).toBeNull();
    const window = store.getManuscriptWindow(scope.manuscriptId, scope.branchId, null); const block = blocks()[0]!;
    expect(unknown()).toBeNull();
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: scope.manuscriptId, branchId: scope.branchId, baseRevisionId: window.revisionId, blockId: block.blockId, windowStartBlockId: window.blocks[0]!.blockId,
      baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: 1, insertText: '乙' });
    expect(unknown()).toBe('SCOPE_STALE');
  });

  it('reads the original once outside the transaction, looks again inside it, and blocks when the file moved', async () => {
    await book([{ text: LIST('甲处') }, { text: LIST('乙处'), style: 'c' }]);
    const { key } = db.prepare(`SELECT o.relative_key AS key FROM content_objects o JOIN source_versions s ON s.object_digest = o.object_digest WHERE s.book_id = ?`).get(scope.bookId) as { key: string };
    const path = join(roots.dataRoot, 'objects', ...key.split('/')); const bytes = readFileSync(path);
    const inside = <T>(work: () => T): T => { db.exec('BEGIN IMMEDIATE'); try { return work(); } finally { db.exec('ROLLBACK'); } };
    // Never parsed under the write lock.
    expect(inside(unknown)).toBe('SOURCE_NOT_CHECKED');
    const outside = lightEditProtections(db, scope);
    expect(outside!.verseBlockIds).toEqual([blocks()[1]!.blockId]);
    expect(inside(() => lightEditProtections(db, scope))).toEqual(outside);
    // What the editor can change is read anew inside, over the same reading of the file.
    note(0, '苹果、、梨', '保留原样');
    expect(inside(() => lightEditProtections(db, scope))!.exceptions).toHaveLength(1);
    utimesSync(path, new Date(0), new Date(0));
    expect(inside(unknown)).toBe('SOURCE_NOT_CHECKED');
    expect(unknown()).toBeNull();
    expect(inside(unknown)).toBeNull();
    const altered = Buffer.from(bytes); altered[altered.length - 1] = altered.at(-1)! ^ 1;
    writeFileSync(path, altered);
    expect(inside(unknown)).toBe('SOURCE_NOT_CHECKED');
    expect(unknown()).toBe('SOURCE_UNREADABLE');
    rmSync(path);
    expect(inside(unknown)).toBe('SOURCE_UNREADABLE');
    writeFileSync(path, bytes);
    expect(unknown()).toBeNull();
  });
});
