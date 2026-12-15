import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyInput, CounterexampleReview, frozenRuleRefusals, KNOWN_TASK_DEFECT, quotationFile, type ReviewBook } from '../support/counterexample-review.js';
import { bookRule, exceptionTrail, KNOWN_TRAIL_DEFECT, refusalCode, refuseCarried, refuseRequests, suggestions } from '../support/binding-exceptions.js';
import { SAMPLE1_UNITS } from '../support/sample1-baseline.js';
import { refuseOutwardDocx } from '../support/outward-docx.js';
import { PINNED_TEXTS, QUOTATION_CASES, founded } from '../support/quotation-chain.js';
import { KNOWN_QUOTATION_DEFECT, refuseQuotations } from '../support/quotation-trail.js';

// Long half of the Gate 0 counterexamples (Issue #1847): quotation, 本书例外, authority, interrupted writes, Book isolation and outward
// files over the real store. Each check passes on an ordinary control and names a known-bad one by its reason. Where the baseline product
// is itself the bad one, the expectation is the refusal; `product-verdict.verdict.ts` is what fails on the product.

let session: CounterexampleReview;
beforeEach(async () => { session = await CounterexampleReview.open(); });
afterEach(async () => { await session.close(); });

describe('原文 from a model answer to the exported file', () => {
  it('prints founded quotations from the pinned revision after later edits and a restart', async () => {
    session.prefer('合成内部社规标记');
    const cases = founded(QUOTATION_CASES);
    const { docx, pinned, revisions } = await quotationFile(session, cases);
    expect(refuseQuotations(docx, pinned, cases)).toEqual([]);
    expect(refuseOutwardDocx(docx, { required: cases.map(({ name, quote, original }) => ({ name, text: original ?? quote })),
      internal: [{ name: 'house-rule', text: '合成内部社规标记' }] })).toEqual([]);
    // Read against any other revision of the same manuscript, the same correct file is refused as the wrong source.
    const others = revisions.filter((texts) => !texts.some((text) => text.startsWith(PINNED_TEXTS[0]!)));
    expect(others.length).toBeGreaterThanOrEqual(2);
    for (const texts of others) expect(refuseQuotations(docx, texts, cases)).toContain('SOURCE_MISMATCH:unique');
  });

  it('catches this baseline storing and printing an unmatched or former-revision quotation as 原文', async () => {
    const { docx, pinned, revisions } = await quotationFile(session, QUOTATION_CASES);
    const former = QUOTATION_CASES.find(({ name }) => name === 'earlier-revision')!;
    expect(revisions.some((texts) => texts.some((text) => text.includes(former.quote)))).toBe(true);
    expect(refuseQuotations(docx, pinned, QUOTATION_CASES)).toEqual(KNOWN_QUOTATION_DEFECT);
  });
});

describe('本书例外 from the rule list to Apply', () => {
  it.each([true, false])('freezes a same-dimension exception of each Book and catches the cross-dimension loss (exceptions first: %s)', async (first) => {
    expect((await frozenRuleRefusals(session, first)).refusals).toEqual(KNOWN_TASK_DEFECT);
  });
  it('freezes every same-dimension exception at 19, 20 and 21 rules', async () => {
    expect((await frozenRuleRefusals(session, true, ['same-dimension'])).refusals).toEqual([]);
  });
  it.each(['same-dimension', 'cross-dimension'] as const)('follows a %s exception beside 20 rules through the frozen task, the sent requests and Apply', async (name) => {
    const { refusals, units } = await exceptionTrail(session, name, 20);
    expect(units).toBe(SAMPLE1_UNITS);
    expect(refusals).toEqual(name === 'same-dimension' ? [] : KNOWN_TRAIL_DEFECT);
  });
  it('carries the cross-dimension exception everywhere while the list still has room', async () => {
    expect(await exceptionTrail(session, 'cross-dimension', 19)).toMatchObject({ refusals: [], units: SAMPLE1_UNITS });
  });
  it('holds a decision made at one place against Apply and against the next Run, with the rule list full', async () => {
    const book = await session.importBook('合成本处决定');
    for (let index = 0; index < 21; index += 1) session.prefer(`合成社规${index}`);
    session.answer = suggestions(2);
    const run = await session.review(book), [kept, other] = run.findings;
    const original = session.workingText(book, kept!.blockId);
    session.store.recordReviewFindingDisposition(book.bookId, run.reviewRunId, kept!.findingId, '本处保留');
    expect(refusalCode(() => session.applyFinding(book, kept!))).toBe('MARK_NOT_FOUND');
    await session.restart();
    const again = (await session.review(book)).findings.find((finding) => finding.markId === kept!.markId)!;
    expect(again.status).toBe('ignored');
    expect(refusalCode(() => session.applyFinding(book, again))).toBe('MARK_NOT_FOUND');
    expect(session.workingText(book, kept!.blockId) === original).toBe(true);
    // The undecided neighbour is still the editor's to accept.
    expect(refusalCode(() => session.applyFinding(book, other!))).toBe('accepted');
  });
});

describe('authority, data roots and Books', () => {
  it('gives every session a data root of its own, outside the checkout', async () => {
    const book = await session.importBook('合成隔离');
    const beside = await CounterexampleReview.open();
    try {
      expect(beside.roots.dataRoot).not.toBe(session.roots.dataRoot);
      for (const { roots } of [session, beside]) expect(roots.dataRoot.startsWith(roots.codeRoot)).toBe(false);
      expect(beside.rows('SELECT book_id FROM books')).toEqual([]);
      expect(session.rows('SELECT book_id FROM books')).toEqual([{ book_id: book.bookId }]);
    } finally { await beside.close(); }
    expect(existsSync(beside.roots.dataRoot)).toBe(false);
  });

  it('sends nothing before authorization, with a stale plan or after a restart, and sends once authorized', async () => {
    const book = await session.importBook('合成授权');
    const run = session.prepare(book);
    const stale = { ...run, categories: run.categories.map((category) => ({ ...category, planEnvelopeDigest: '0'.repeat(64) })) };
    const attempt = async (): Promise<string> => { try { await session.drive(book, run); return 'accepted'; } catch (error) { return refusalCode(() => { throw error; }); } };
    expect(await attempt()).toBe('REVIEW_RUN_NOT_AUTHORIZED');
    expect(refusalCode(() => session.authorize(book, stale))).toBe('REVIEW_AUTHORIZATION_STALE');
    await session.restart();
    expect(await attempt()).toBe('REVIEW_RUN_NOT_AUTHORIZED');
    expect(session.bodies).toHaveLength(0);
    session.authorize(book, run);
    expect((await session.drive(book, run)).state).toBe('settled');
    expect(session.bodies.length).toBeGreaterThan(0);
  });

  it('keeps one Book’s words, rules, Run and report out of another after a restart', async () => {
    const own = await session.importBook('甲书'), other = await session.importBook('乙书');
    const words = '合成甲书专有正文。';
    session.type(own, session.paragraphs(own)[0]!.blockId, 0, words);
    for (const [book, title] of [[own, '甲书'], [other, '乙书']] as const) session.prefer(bookRule(title, 'same-dimension'), book.bookId);
    session.answer = suggestions(1);
    const first = await session.review(own);
    const report = session.store.generateReviewReport(own.bookId, first.reviewRunId).run!.report!;
    const sent = session.bodies.length;
    await session.restart();
    const second = await session.review(other);
    const binding = [{ name: 'own', text: bookRule('乙书', 'same-dimension') }], foreign = [words, bookRule('甲书', 'same-dimension')];
    expect(refuseCarried(session.frozenRules(second), binding, foreign)).toEqual([]);
    expect(refuseRequests(session.bodies.slice(sent), binding, foreign)).toEqual([]);
    // The same question finds the other Book's words where they do stand.
    expect(refuseRequests(session.bodies.slice(0, sent), binding, foreign)).toEqual(['EXCEPTION_DROPPED:own', 'FOREIGN_BOOK_RULE']);
    expect(refusalCode(() => session.store.inspectReviewWorkspace(other.bookId, first.reviewRunId))).toBe('REVIEW_RUN_NOT_FOUND');
    const crossed = await session.export(other, { kind: 'report', reportId: report.reportId }, '合成串书.docx').catch((error: unknown) => refusalCode(() => { throw error; }));
    expect(crossed).toBe('EXPORT_TARGET_NOT_FOUND');
  });
});

describe('a write cut off by the death of its process', () => {
  const child = (): string => join(session.roots.codeRoot, '.cache', 'service', `apply-crash-child-${process.pid}.mjs`);
  beforeEach(async () => {
    await mkdir(join(session.roots.codeRoot, '.cache', 'service'), { recursive: true });
    await build({ entryPoints: [join(session.roots.codeRoot, 'tests/support/apply-crash-child.ts')], outfile: child(), bundle: true, packages: 'external', platform: 'node', format: 'esm',
      target: 'node24.18', logLevel: 'silent' });
  });
  afterEach(async () => { await rm(child(), { force: true }); });

  interface Written { text: string; decisions: number; receipts: number }
  const written = (book: ReviewBook, blockId: string): Written => ({ text: session.workingText(book, blockId),
    decisions: Number(session.rows('SELECT count(*) AS total FROM proposal_item_decisions')[0]!.total), receipts: Number(session.rows('SELECT count(*) AS total FROM manuscript_effect_receipts')[0]!.total) });
  /** Nothing or everything: which of the two a write left, or that it left some of each. */
  const outcome = (before: Written, now: Written): 'unwritten' | 'written' | 'PARTIAL_WRITE' => {
    const moved = [now.text !== before.text, now.decisions === before.decisions + 1, now.receipts === before.receipts + 1];
    const still = [now.text === before.text, now.decisions === before.decisions, now.receipts === before.receipts];
    return still.every(Boolean) ? 'unwritten' : moved.every(Boolean) ? 'written' : 'PARTIAL_WRITE';
  };

  it.each([['before-receipt', 'unwritten'], ['before-commit', 'unwritten'], ['after-commit', 'written'], ['torn', 'PARTIAL_WRITE']] as const)(
    'reopens after a death %s with text, decision and receipt %s', async (point, expected) => {
      const book = await session.importBook('合成中断');
      session.answer = suggestions(1);
      const finding = (await session.review(book)).findings[0]!;
      const before = written(book, finding.blockId), input = applyInput(book, finding);
      const seen = await session.lend(async () => {
        const running = spawn(process.execPath, [child(), session.roots.dataRoot, session.roots.codeRoot, point, JSON.stringify(input)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        let said = '';
        running.stdout.on('data', (bytes) => { said += String(bytes); });
        await once(running, 'close');
        // Read before any product code can repair it, so the judgement is of what the write itself left.
        return { said, left: outcome(before, written(book, finding.blockId)) };
      });
      expect(seen).toEqual({ said: `died:${point}`, left: expected });
      if (point === 'torn') return;
      expect(session.rows('PRAGMA integrity_check').map((row) => row.integrity_check)).toEqual(['ok']);
      expect(session.rows('PRAGMA foreign_key_check')).toEqual([]);
      // The same command again finishes the one write; it never makes a second.
      expect(refusalCode(() => session.store.applyChangeSuggestion(input))).toBe('accepted');
      await session.restart();
      expect(outcome(before, written(book, finding.blockId))).toBe('written');
    });
});

describe('the manuscript file an author receives today', () => {
  it('holds the chosen 批注 and the source words, and none of the editor’s own notes', async () => {
    const book = await session.importBook('合成对外稿件');
    session.prefer('合成内部社规标记');
    const [first, second] = session.paragraphs(book);
    const source = first!.text;
    const mark = (block: typeof first, kind: 'annotation' | 'editor-note', body: string): void => {
      const view = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
      session.store.createEditorialMark({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: view.blocks[0]!.blockId, clientMarkId: randomUUID(),
        baseRevisionId: view.revisionId, expectedJournalSequence: view.journalSequence, blockId: block!.blockId, baseBlockDigest: block!.digest, fromGrapheme: 0, toGrapheme: 2,
        selectedText: block!.text.slice(0, 2), kind, highlightColor: null, body, proposedText: null, rationale: null });
    };
    mark(first, 'annotation', '合成对外批注，请核对。');
    mark(second, 'editor-note', '合成内部备注标记');
    const docx = await session.export(book, { kind: 'current' }, '合成稿件.docx');
    const parts = [...await session.sourceParts(), 'word/comments.xml', 'word/commentsExtended.xml', 'word/people.xml'];
    const expected = { required: [{ name: 'annotation', text: '合成对外批注，请核对。', channel: 'comment' }, { name: 'source-text', text: source }],
      internal: [{ name: 'editor-note', text: '合成内部备注标记' }, { name: 'house-rule', text: '合成内部社规标记' }], parts, allow: { comments: true } } as const;
    expect(refuseOutwardDocx(docx, expected)).toEqual([]);
    // Neither text answers for the other: each is in its own place in the real file and in no other.
    const [annotation, words] = expected.required;
    expect(refuseOutwardDocx(docx, { ...expected, required: [{ ...annotation, channel: 'visible' }, { ...words, channel: 'comment' }] }))
      .toEqual(['REQUIRED_MISSING:annotation', 'REQUIRED_MISSING:source-text']);
    // The same file against an expectation that calls its own 批注 internal: the check does look inside it.
    expect(refuseOutwardDocx(docx, { ...expected, internal: [{ name: 'annotation', text: '合成对外批注' }] })).toEqual(['INTERNAL_TEXT:annotation:comment']);
  });
});
