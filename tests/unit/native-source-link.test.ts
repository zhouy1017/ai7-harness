import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { nativePageAddress } from '../../src/service/analysis/native-web-source.js';
import { inspectSearchSuggestions } from '../../src/service/search-suggestions.js';
import { runReportDigest, runReportProjection, type RunReportRecord } from '../../src/service/analysis/run-report.js';
import { ANALYSIS_LEDGER_SCHEMA_SQL } from '../../src/service/task-authorization.js';
import { nativePageIdentity, readNativePageIdentity, readRenderSearchSuggestions, readSearchSuggestionLink, readSearchSuggestionsIdentity } from '../../src/shared/native-source-link.js';
import { MAX_FRAME_BYTES } from '../../src/shared/protocol.js';
import type { NativeWebSourceRecord } from '../../src/shared/protocol/native-web.js';

// #1771 S4: a page the model's own web tools listed is named by its place in one sealed Run Report, and only a public page of
// this Book's report is answered. Synthetic records in the ledger's own tables; nothing is opened.

const BOOK = 'b0000000-0000-4000-8000-000000000001', OTHER = 'b0000000-0000-4000-8000-000000000002';
const RUN = 'c0000000-0000-4000-8000-000000000001', TASK = 'd0000000-0000-4000-8000-000000000001';
const page = (url: string | null, kind: NativeWebSourceRecord['kind'] = 'page'): NativeWebSourceRecord => ({ url, title: '合成页面', kind });
const PAGE = 'https://museum.example.org/zun?from=search', REDIRECT = 'https://grounding.example.com/redirect/synthetic';
const STEPS = [
  { sources: [page('https://first.example.org/')] },
  { sources: [page(REDIRECT, 'provider-redirect'), page(PAGE), page(null, 'provider-feed'), page('http://plain.example.org/'), page('https://127.0.0.1/admin'), page('https://router.local/'),
    page('https://user:pass@example.org/'), page('file:///C:/Windows/notepad.exe')] },
];
const record = { runRecordId: RUN, nativeWeb: { steps: STEPS } } as unknown as RunReportRecord;
const REPORT = { ...record, reportDigest: runReportDigest(record) };
const identity = { bookId: BOOK, runRecordId: RUN, reportDigest: REPORT.reportDigest, step: 1, source: 1 };

let db: DatabaseSync;
function seal(report: RunReportRecord | null, change: { digest?: string; reportDigest?: string } = {}): void {
  const outcome = canonicalRecord({ ...(report === null ? {} : { report, reportDigest: change.reportDigest ?? runReportDigest(report) }) });
  db.prepare('INSERT INTO analysis_task_outcomes VALUES (?,?,?,?,NULL,?,?,?)').run('outcome', TASK, RUN, 'completed', '2026-12-13T00:00:00.000Z', outcome.json, change.digest ?? outcome.digest);
}
beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  db.exec(ANALYSIS_LEDGER_SCHEMA_SQL.analysis_task_intents);
  db.exec(ANALYSIS_LEDGER_SCHEMA_SQL.analysis_task_outcomes);
  db.prepare(`INSERT INTO analysis_task_intents(task_intent_id, book_id, kind, contract_version, goal, created_at, canonical_json, sha256, mode)
    VALUES (?, ?, 'factual-review', 'ai7.factual-review/1', '合成目标', '', '{}', ?, 'whole-manuscript')`).run(TASK, BOOK, '0'.repeat(64));
});
afterEach(() => db.close());
const codeOf = (request: typeof identity): string => { try { return nativePageAddress(db, request); } catch (error) { return (error as { code: string }).code; } };

describe('a page of a sealed Run Report', () => {
  it('answers exactly the recorded address of the named step and source', () => {
    seal(record);
    expect(codeOf(identity)).toBe(PAGE);
    expect(codeOf({ ...identity, step: 0, source: 0 })).toBe('https://first.example.org/');
  });

  it('refuses another Book, another Run, another report and a place the report does not hold', () => {
    seal(record);
    expect(codeOf({ ...identity, bookId: OTHER })).toBe('NATIVE_WEB_REPORT_NOT_FOUND');
    expect(codeOf({ ...identity, runRecordId: TASK })).toBe('NATIVE_WEB_REPORT_NOT_FOUND');
    expect(codeOf({ ...identity, reportDigest: 'f'.repeat(64) })).toBe('NATIVE_WEB_REPORT_STALE');
    expect(codeOf({ ...identity, step: 2 })).toBe('NATIVE_WEB_SOURCE_NOT_FOUND');
    expect(codeOf({ ...identity, source: 99 })).toBe('NATIVE_WEB_SOURCE_NOT_FOUND');
  });

  it('never answers a redirect, a feed, an insecure, local or credentialed address, or another scheme', () => {
    seal(record);
    for (const source of [0, 2, 3, 4, 5, 6, 7]) expect(codeOf({ ...identity, source })).toBe('NATIVE_WEB_SOURCE_NOT_PAGE');
  });

  it.each([
    ['an outcome whose digest differs', { digest: 'e'.repeat(64) }], ['a report whose digest differs', { reportDigest: 'e'.repeat(64) }],
  ])('refuses %s from its record', (_name, change) => {
    seal(record, change);
    expect(codeOf(identity)).toBe('ANALYSIS_RECORD_INVALID');
  });

  it('refuses a Run whose report has no native web record, or that kept no report', () => {
    const earlier = { runRecordId: RUN } as RunReportRecord;
    seal(earlier);
    expect(codeOf({ ...identity, reportDigest: runReportDigest(earlier) })).toBe('NATIVE_WEB_SOURCE_NOT_FOUND');
    db.exec('DELETE FROM analysis_task_outcomes');
    seal(null);
    expect(codeOf(identity)).toBe('NATIVE_WEB_REPORT_NOT_FOUND');
  });
});

// W6: the markup of one sealed step, for the main process alone.
describe('the Search Suggestions of a sealed Run Report', () => {
  const HTML = '<div><a href="https://www.example.com/">合成建议</a></div>';
  const suggested = (html: string): RunReportRecord => ({ runRecordId: RUN, nativeWeb: { steps: [{ sources: [], searchSuggestions: null }, { sources: [], searchSuggestions: { state: 'provided', html } },
    { sources: [], searchSuggestions: { state: 'missing' } }] } }) as unknown as RunReportRecord;
  const place = (report: RunReportRecord, step = 1) => ({ bookId: BOOK, runRecordId: RUN, reportDigest: runReportDigest(report), step });
  const answerOf = (request: ReturnType<typeof place>): string => {
    try { return inspectSearchSuggestions({ authority: db }, request).html; } catch (error) { return (error as { code: string }).code; }
  };

  it('are answered exactly as recorded, only for this Book, Run, report and step', () => {
    const report = suggested(HTML);
    seal(report);
    expect(answerOf(place(report))).toBe(HTML);
    expect(answerOf({ ...place(report), bookId: OTHER })).toBe('NATIVE_WEB_REPORT_NOT_FOUND');
    expect(answerOf({ ...place(report), runRecordId: TASK })).toBe('NATIVE_WEB_REPORT_NOT_FOUND');
    expect(answerOf({ ...place(report), reportDigest: 'f'.repeat(64) })).toBe('NATIVE_WEB_REPORT_STALE');
    for (const step of [0, 2, 3]) expect(answerOf(place(report, step))).toBe('NATIVE_WEB_SUGGESTIONS_NOT_FOUND');
  });

  it.each([
    ['an outcome whose digest differs', { digest: 'e'.repeat(64) }], ['a report whose digest differs', { reportDigest: 'e'.repeat(64) }],
  ])('refuse %s from its record', (_name, change) => {
    const report = suggested(HTML);
    seal(report, change);
    expect(answerOf(place(report))).toBe('ANALYSIS_RECORD_INVALID');
  });

  it('are refused whole when they are too large for a frame', () => {
    const report = suggested(`<p>${'"'.repeat(MAX_FRAME_BYTES / 4)}</p>`);
    seal(report);
    expect(answerOf(place(report))).toBe('AI7_SUGGESTIONS_NOT_SHOWN');
  });

  it('reach a window by state alone, under the digest of the whole record', () => {
    const report = suggested(HTML);
    const shown = runReportProjection(report);
    expect(shown.reportDigest).toBe(runReportDigest(report));
    expect(shown.nativeWeb!.steps.map((step) => step.searchSuggestions)).toEqual([null, { state: 'provided' }, { state: 'missing' }]);
    expect(JSON.stringify(shown)).not.toContain('合成建议');
    expect(JSON.stringify(report)).toContain('合成建议');
    // A report from before the model's own web tools reads as it did.
    expect(runReportProjection({ runRecordId: RUN } as RunReportRecord)).not.toHaveProperty('nativeWeb');
  });

  const given = { bookId: BOOK, runRecordId: RUN, reportDigest: REPORT.reportDigest, step: 1 };
  it('are named by exactly a step, a link of it, or a drawing of it', () => {
    expect(readSearchSuggestionsIdentity({ ...given })).toEqual(given);
    expect(readSearchSuggestionLink({ ...given, link: 2 })).toEqual({ ...given, link: 2 });
    for (const [width, scale] of [[160, 0.5], [4096, 4], [701, 1.25]]) expect(readRenderSearchSuggestions({ ...given, width, scale })).toEqual({ ...given, width, scale });
  });
  it.each([
    null, [], given.bookId, { ...given, html: HTML }, { ...given, step: -1 }, { ...given, step: 0.5 }, { ...given, reportDigest: 'latest' }, { ...given, runRecordId: 'latest' },
  ])('are refused under any other name: %j', (input) => {
    expect(readSearchSuggestionsIdentity(input)).toBeNull();
    expect(readSearchSuggestionLink(input === null || typeof input !== 'object' ? input : { ...input, link: 0 })).toBeNull();
    expect(readRenderSearchSuggestions(input === null || typeof input !== 'object' ? input : { ...input, width: 600, scale: 1 })).toBeNull();
  });
  it('take no link that is not a place and no size out of bounds', () => {
    for (const link of [undefined, -1, 1.5, '0', 100_000]) expect(readSearchSuggestionLink({ ...given, link })).toBeNull();
    expect(readSearchSuggestionLink({ ...given, link: 0, address: PAGE })).toBeNull();
    for (const size of [{ width: 159, scale: 1 }, { width: 4097, scale: 1 }, { width: 600.5, scale: 1 }, { width: '600', scale: 1 }, { width: 600, scale: 0.4 }, { width: 600, scale: 4.1 }, { width: 600, scale: Number.NaN }, { width: 600 },
      { width: 600, scale: 1, theme: 'dark' }]) expect(readRenderSearchSuggestions({ ...given, ...size })).toBeNull();
  });
});

describe('the identity the interface sends', () => {
  it('is made only for a page a browser may open, at its original place', () => {
    expect(nativePageIdentity(BOOK, REPORT, 1, 1)).toEqual(identity);
    for (const [step, source] of [[1, 0], [1, 2], [1, 3], [1, 6], [1, 7], [1, 8], [2, 0]] as const) expect(nativePageIdentity(BOOK, REPORT, step, source)).toBeNull();
    expect(nativePageIdentity(BOOK, { runRecordId: RUN, reportDigest: REPORT.reportDigest }, 0, 0)).toBeNull();
  });

  it.each([
    null, [], PAGE, { ...identity, address: PAGE }, { ...identity, cardId: 'src_0123456789abcdef0123' }, { ...identity, evidenceId: TASK }, { ...identity, source: undefined },
    { ...identity, bookId: 'book' }, { ...identity, runRecordId: 'latest' }, { ...identity, reportDigest: 'latest' }, { ...identity, step: -1 }, { ...identity, step: '1' }, { ...identity, source: 0.5 },
    { ...identity, source: 100_000 },
  ])('is refused when it is not exactly the closed form: %j', (input) => {
    expect(readNativePageIdentity(input)).toBeNull();
  });
  it('is read back unchanged', () => expect(readNativePageIdentity({ ...identity })).toEqual(identity));
});
