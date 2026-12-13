import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { nativePageAddress } from '../../src/service/analysis/native-web-source.js';
import { runReportDigest, type RunReportRecord } from '../../src/service/analysis/run-report.js';
import { ANALYSIS_LEDGER_SCHEMA_SQL } from '../../src/service/task-authorization.js';
import { nativePageIdentity, readNativePageIdentity } from '../../src/shared/native-source-link.js';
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
