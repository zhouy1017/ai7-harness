import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import type { ReviewReportRecord } from '../../src/shared/protocol.js';
import { refusalCode } from '../support/binding-exceptions.js';
import { applyInput, CounterexampleReview, quotationFile } from '../support/counterexample-review.js';
import { readDocx } from '../support/outward-docx.js';
import { PINNED_TEXTS, QUOTATION_CASES } from '../support/quotation-chain.js';
import { refuseQuotations } from '../support/quotation-trail.js';

// Issue #1862 over the real store: what a finding's words may be called after they were stored, read back, restarted and exported,
// for findings written now and for records as 0.7.9 left them. Expected words are the authored ones or SQL reads, never the product's.

let session: CounterexampleReview;
beforeEach(async () => { session = await CounterexampleReview.open(); });
afterEach(async () => { await session.close(); });

const UNFOUNDED = QUOTATION_CASES.filter(({ name }) => name === 'rewritten' || name === 'earlier-revision');
const words = (docx: Uint8Array): string => readDocx(docx).text.map(({ text }) => text).join('\n');
type Chain = Awaited<ReturnType<typeof quotationFile>>;

/** Records as an earlier version wrote them, added while the store is closed. Nothing already recorded is touched. */
async function record(write: (db: DatabaseSync) => void): Promise<void> {
  await session.lend(async () => {
    const db = new DatabaseSync(join(session.roots.dataRoot, 'store', 'ai7.sqlite'));
    try { write(db); } finally { db.close(); }
  });
}
/** One more finding of this Run, its stored record changed as asked and its mark left out. */
function addFinding(db: DatabaseSync, run: Chain['run'], from: string, change: (stored: Record<string, unknown>) => Record<string, unknown>): string {
  const row = db.prepare('SELECT * FROM review_findings WHERE review_run_id = ? AND finding_id = ?').get(run.reviewRunId, from)!;
  const last = Number(db.prepare('SELECT max(ordinal) last FROM review_findings WHERE review_run_id = ?').get(run.reviewRunId)!.last);
  const findingId = `rvf_${createHash('sha256').update(randomUUID()).digest('hex').slice(0, 24)}`;
  const stored = change({ ...(JSON.parse(String(row.canonical_json)) as Record<string, unknown>), findingId, ordinal: last + 1, kindRef: findingId, markId: null, anchor: 'anchor-changed' });
  const { json, digest } = canonicalRecord(stored);
  db.prepare(`INSERT INTO review_findings(review_run_id, finding_id, category_id, ordinal, kind_ref, severity, output, risk_point, block_id, from_grapheme, to_grapheme,
    quote, note, replacement, clause_ref, state_line, mark_id, anchor, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?, 'annotation', 0, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'anchor-changed', ?, ?)`)
    .run(run.reviewRunId, findingId, String(row.category_id), last + 1, findingId, String(row.severity), String(stored.blockId), Number(stored.fromGrapheme), Number(stored.toGrapheme),
      String(stored.quote), String(stored.note), json, digest);
  return findingId;
}
const named = (run: Chain['run'], name: string): Chain['run']['findings'][number] => {
  const { tag } = QUOTATION_CASES.find((entry) => entry.name === name)!;
  return run.findings.find((finding) => finding.note.includes(tag))!;
};

describe('a finding stored now', () => {
  it('keeps the manuscript’s words, never the model’s, and reads each level back from its own revision after a restart', async () => {
    const { book, run, docx, pinned } = await quotationFile(session, QUOTATION_CASES);
    const opened = session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!;
    const levels = Object.fromEntries(QUOTATION_CASES.map(({ name }) => [name, named(opened, name)?.quotation?.level]));
    expect(levels).toEqual({ unique: 'verbatim', 'aligned-punctuation': 'verbatim', repeated: 'candidates', 'combined-characters': 'verbatim',
      // Half of a combined character is no quotation at all: the finding stays in the excluded list.
      'half-character': undefined, rewritten: 'context', 'earlier-revision': 'context' });
    expect(opened.excluded!.map((entry) => entry.reasonCode)).toEqual(['quote-not-found']);
    for (const { name, quote, original, standing } of QUOTATION_CASES) {
      const finding = named(opened, name);
      if (standing === 'verbatim') expect(finding.quote).toBe(original ?? quote);
      else if (finding !== undefined) { expect(finding.quote).toBe(''); expect(pinned).toContain(finding.quotation!.context); }
    }
    expect(named(opened, 'repeated').quotation).toMatchObject({ placeCount: 2, places: [{ occurrence: 1 }, { occurrence: 2 }] });
    const stored = session.rows('SELECT quote, canonical_json FROM review_findings WHERE review_run_id = ?', run.reviewRunId);
    for (const { quote } of UNFOUNDED) expect(stored.some((row) => String(row.quote).includes(quote) || String(row.canonical_json).includes(quote))).toBe(false);
    expect(refuseQuotations(docx, pinned, QUOTATION_CASES)).toEqual([]);
    for (const { quote } of UNFOUNDED) expect(words(docx)).not.toContain(quote);
  });

  it('lets no unsettled place reach Apply, and applies the settled one as before', async () => {
    const book = await session.importBook('合成待选位置');
    const block = session.paragraphs(book)[0]!;
    session.type(book, block.blockId, 0, PINNED_TEXTS[1]!);
    const finding = { blockOrdinal: 1, quote: '合成重句一遍', severity: 'should' as const, note: '请编辑核对。', replacement: '合成重句两遍' };
    session.answer = (blocks) => {
      const blockOrdinal = blocks.find((entry) => entry.text.startsWith(PINNED_TEXTS[1]!))!.ordinal;
      return [{ ...finding, blockOrdinal }, { ...finding, blockOrdinal, occurrence: 2 }, { ...finding, blockOrdinal, quote: '合成并无此句' }];
    };
    const run = await session.review(book);
    const before = session.workingText(book, block.blockId);
    const open = run.findings.filter((entry) => entry.quotation!.level !== 'verbatim'), settled = run.findings.filter((entry) => entry.quotation!.level === 'verbatim');
    expect(open.map((entry) => [entry.quotation!.level, entry.output, entry.replacement])).toEqual([['candidates', 'annotation', null], ['context', 'annotation', null]]);
    for (const entry of open) expect(refusalCode(() => session.applyFinding(book, entry))).not.toBe('accepted');
    expect(session.workingText(book, block.blockId)).toBe(before);
    const items = session.store.inspectBookFindings(book.bookId).items.filter((item) => item.suggestion !== undefined);
    expect(items.map((item) => item.suggestion!.markId)).toEqual([settled[0]!.markId]);
    expect(refusalCode(() => session.store.applyChangeSuggestion(applyInput(book, settled[0]!)))).toBe('accepted');
    expect(session.workingText(book, block.blockId)).toBe(before.replace('，合成重句一遍', '，合成重句两遍'));
  });
});

describe('a record 0.7.9 left behind', () => {
  it('is judged from its own revision, withheld where that fails, and never rewritten', async () => {
    const { book, run, pinned } = await quotationFile(session, QUOTATION_CASES);
    const unique = named(run, 'unique'), repeated = named(run, 'repeated'), [rewritten] = UNFOUNDED;
    const legacy = (change: Record<string, unknown>) => (stored: Record<string, unknown>) => { const { quotation: _level, ...rest } = stored; return { ...rest, ...change }; };
    let ids: Record<string, string> = {};
    await record((db) => {
      const add = (from: string, change: Record<string, unknown>): string => addFinding(db, run, from, legacy(change));
      ids = {
        founded: add(unique.findingId, { note: '旧记录甲。' }),
        guessed: add(repeated.findingId, { note: '【锚点不唯一】旧记录乙。' }),
        mismatch: add(named(run, 'rewritten').findingId, { quote: rewritten!.quote, note: '【引文未逐字匹配】旧记录丙。' }),
        shortened: add(unique.findingId, { quote: '合成…', note: '旧记录丁。' }),
        // The words still stand in today's manuscript, but the revision this one was read in is gone.
        missing: addFinding(db, run, unique.findingId, (stored) => ({ ...stored, note: '旧记录戊。', quotation: { level: 'verbatim', revisionId: randomUUID() } })),
      };
    });
    const before = session.rows('SELECT canonical_json, sha256 FROM review_findings WHERE review_run_id = ? ORDER BY ordinal', run.reviewRunId);
    const read = (): Record<string, unknown> => {
      const { findings } = session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!;
      return Object.fromEntries(Object.entries(ids).map(([name, id]) => { const { quote, quotation } = findings.find((finding) => finding.findingId === id)!; return [name, [quote, quotation!.level, quotation!.reason]]; }));
    };
    const expected = { founded: [unique.quote, 'verbatim', undefined], guessed: ['合成重句一遍', 'candidates', 'repeated'], mismatch: ['', 'context', 'not-in-text'],
      shortened: ['', 'context', 'not-in-text'], missing: ['', 'unlocated', 'revision-missing'] };
    expect(read()).toEqual(expected);
    await session.restart();
    expect(read()).toEqual(expected);

    // A report version recorded with the model's words as 原文: exporting it again reads the revision, and leaves the record alone.
    const [held] = session.rows('SELECT report_id, canonical_json FROM review_reports WHERE review_run_id = ? ORDER BY version DESC LIMIT 1', run.reviewRunId);
    const reportId = randomUUID(), recorded = JSON.parse(String(held!.canonical_json)) as ReviewReportRecord;
    const said: Record<string, string> = { founded: unique.quote, guessed: '合成重句一遍', mismatch: rewritten!.quote, shortened: '合成…', missing: unique.quote };
    const notes: Record<string, string> = { founded: '旧记录甲。', guessed: '【锚点不唯一】旧记录乙。', mismatch: '【引文未逐字匹配】旧记录丙。', shortened: '旧记录丁。', missing: '旧记录戊。' };
    const entries = Object.entries(ids).map(([name, id]) => { const { quotation: _level, ...entry } = recorded.findings!.entries[0]!;
      return { ...entry, findingIds: [id], originalText: said[name]!, quote: said[name]!, summary: notes[name]!, reason: notes[name]!, rationale: notes[name]!, suggestedText: name === 'guessed' ? '旧改法' : null }; });
    const old = canonicalRecord({ ...recorded, version: 2, mustItems: { ...recorded.mustItems, items: [] }, findings: { title: '发现详单', entries, omitted: 0 } });
    await record((db) => { db.prepare('INSERT INTO review_reports(report_id, review_run_id, version, generated_at, canonical_json, sha256) VALUES (?, ?, 2, ?, ?, ?)')
      .run(reportId, run.reviewRunId, recorded.generatedAt, old.json, old.digest); });
    const docx = await session.export(book, { kind: 'report', reportId }, '合成旧报告.docx');
    const rows = Object.fromEntries(readDocx(docx).tables.flatMap((table) => {
      const name = Object.keys(notes).find((key) => table.flat().join('').includes(notes[key]!.replace(/^【[^】]+】/u, '')));
      return name === undefined ? [] : [[name, Object.fromEntries(table.map(([label, value]) => [label, value]))]];
    })) as Record<string, Record<string, string>>;
    const ORIGINAL = '问题所对应的原文', CHECK = '原文核对';
    expect(rows.founded).toMatchObject({ [ORIGINAL]: unique.quote });
    expect(rows.founded).not.toHaveProperty(CHECK);
    expect(rows.guessed).toMatchObject({ [ORIGINAL]: '合成重句一遍', [CHECK]: expect.stringContaining('待选位置') });
    expect(rows.guessed!['建议修改后的文本']).not.toContain('旧改法');
    expect(rows.mismatch).toMatchObject({ [ORIGINAL]: '（未能逐字定位）', [CHECK]: expect.stringContaining('只能定位到这一段') });
    expect(pinned).toContain(rows.mismatch!['所在段落（上下文，非引文）']);
    expect(rows.missing).toMatchObject({ [ORIGINAL]: '（未能逐字定位）', [CHECK]: expect.stringContaining('所审的稿件版本已无法读取') });
    expect(JSON.stringify(rows.missing)).not.toContain(unique.quote);
    expect(words(docx)).not.toContain(rewritten!.quote);
    expect(session.rows('SELECT canonical_json, sha256 FROM review_reports WHERE report_id = ?', reportId)).toEqual([{ canonical_json: old.json, sha256: old.digest }]);
    expect(session.rows('SELECT canonical_json, sha256 FROM review_findings WHERE review_run_id = ? ORDER BY ordinal', run.reviewRunId)).toEqual(before);
  });
});
