import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryScope, OutlineReceipt } from '../../shared/protocol/delivery-drafts.js';
import type { ReplySource, SentOutline, SentThread } from '../../shared/protocol/returned-threads.js';
import { canonicalRecord } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import { asNumber, asString, requireStore, sha256, type SqlRow } from '../store-records.js';
import type { ReadReply } from './threads-reader.js';

/**
 * Three append-only records beside the author outline's own: which marks a file was sent with, what a returned file said, and who
 * the editor says wrote a reply. Export, receipt and delivery stay with `delivery-draft-store.ts`.
 */
export const RETURNED_THREADS_SCHEMA_SQL = {
  returned_thread_files: `CREATE TABLE returned_thread_files (
    export_id TEXT PRIMARY KEY REFERENCES author_outline_exports(export_id),
    file_mark TEXT NOT NULL UNIQUE CHECK(length(file_mark) = 32),
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64)
  ) STRICT`,
  // A return can only follow a recorded delivery.
  returned_thread_reads: `CREATE TABLE returned_thread_reads (
    return_id TEXT PRIMARY KEY,
    export_id TEXT NOT NULL REFERENCES author_outline_deliveries(export_id),
    file_sha256 TEXT NOT NULL CHECK(length(file_sha256) = 64),
    file_bytes INTEGER NOT NULL CHECK(file_bytes > 0),
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    received_at TEXT NOT NULL,
    UNIQUE(export_id,file_sha256)
  ) STRICT`,
  returned_thread_claims: `CREATE TABLE returned_thread_claims (
    reply_id TEXT NOT NULL CHECK(length(reply_id) = 64),
    revision INTEGER NOT NULL CHECK(revision >= 1),
    return_id TEXT NOT NULL REFERENCES returned_thread_reads(return_id),
    source_kind TEXT CHECK(source_kind IN ('author','other')),
    source_label TEXT,
    actor TEXT NOT NULL CHECK(actor = '本机编辑'),
    recorded_at TEXT NOT NULL,
    PRIMARY KEY(reply_id,revision),
    CHECK((source_label IS NOT NULL) = (source_kind IS 'other'))
  ) STRICT`,
} as const;

export const RETURNED_THREADS_TRIGGER_SQL = appendOnly(Object.fromEntries(
  Object.keys(RETURNED_THREADS_SCHEMA_SQL).map((table) => [table, 'RETURNED_HISTORY_IMMUTABLE']),
));

/** The global schema owner invokes this once inside its installation transaction, after the delivery draft tables. */
export function installReturnedThreadsSchema(db: DatabaseSync): void {
  for (const sql of [...Object.values(RETURNED_THREADS_SCHEMA_SQL), ...Object.values(RETURNED_THREADS_TRIGGER_SQL)]) db.exec(sql);
}

function saved<T>(row: SqlRow): T {
  const json = asString(row.canonical_json);
  requireStore(sha256(json) === row.sha256, 'RETURN_RECORD_DAMAGED', '往来记录不完整，请恢复数据后再打开。');
  return JSON.parse(json) as T;
}

/** Inside the approval transaction of the export it belongs to. */
export function saveSentThreads(db: DatabaseSync, exportId: string, fileMark: string, threads: readonly SentThread[]): void {
  const record = canonicalRecord({ threads });
  db.prepare('INSERT INTO returned_thread_files(export_id,file_mark,canonical_json,sha256) VALUES (?,?,?,?)')
    .run(exportId, fileMark, record.json, record.digest);
}

const SENT = `SELECT e.export_id, d.book_id, d.revision_id, d.run_id, d.view, d.audience, d.version, d.ledger_revision,
    e.file_name, e.payload_sha256, e.approved_at, r.outcome, a.delivered_at, f.canonical_json, f.sha256
  FROM author_outline_exports e JOIN delivery_draft_versions d USING(draft_id)
    LEFT JOIN author_outline_receipts r USING(export_id) LEFT JOIN author_outline_deliveries a USING(export_id)
    LEFT JOIN returned_thread_files f USING(export_id)`;

function sentOutline(row: SqlRow): SentOutline {
  return {
    exportId: asString(row.export_id),
    key: { bookId: asString(row.book_id), revisionId: asString(row.revision_id), runId: asString(row.run_id),
      view: row.view as SentOutline['key']['view'], audience: row.audience as SentOutline['key']['audience'] },
    version: asNumber(row.version), ledgerRevision: asNumber(row.ledger_revision), fileName: asString(row.file_name),
    payloadSha256: asString(row.payload_sha256), approvedAt: asString(row.approved_at),
    outcome: (row.outcome ?? 'ambiguous') as OutlineReceipt['outcome'],
    deliveredAt: row.delivered_at === null ? null : asString(row.delivered_at),
    threads: row.canonical_json === null ? null : saved<{ threads: SentThread[] }>(row).threads,
  };
}

/** Newest first. These rows are read directly, so they stay readable after the manuscript and its ledger have moved on. */
export function sentOutlines(db: DatabaseSync, bookId: string): SentOutline[] {
  return db.prepare(`${SENT} WHERE d.book_id=? ORDER BY e.rowid DESC`).all(bookId).map(sentOutline);
}

export function sentOutlineByMark(db: DatabaseSync, fileMark: string): SentOutline | null {
  const row = db.prepare(`${SENT} WHERE f.file_mark=?`).get(fileMark);
  return row ? sentOutline(row) : null;
}

export interface SavedReturn {
  returnId: string;
  sha256: string;
  bytes: number;
  receivedAt: string;
  replies: ReadReply[];
  missingThreadIds: string[];
}

export function savedReturns(db: DatabaseSync, exportId: string): SavedReturn[] {
  return db.prepare('SELECT * FROM returned_thread_reads WHERE export_id=? ORDER BY rowid').all(exportId).map((row) => ({
    returnId: asString(row.return_id), sha256: asString(row.file_sha256), bytes: asNumber(row.file_bytes), receivedAt: asString(row.received_at),
    ...saved<Pick<SavedReturn, 'replies' | 'missingThreadIds'>>(row),
  }));
}

export function saveReturn(db: DatabaseSync, exportId: string, { returnId, sha256: file, bytes, receivedAt, replies, missingThreadIds }: SavedReturn): void {
  const record = canonicalRecord({ replies, missingThreadIds });
  db.prepare(`INSERT INTO returned_thread_reads(return_id,export_id,file_sha256,file_bytes,canonical_json,sha256,received_at)
    VALUES (?,?,?,?,?,?,?)`).run(returnId, exportId, file, bytes, record.json, record.digest, receivedAt);
}

export interface SavedClaim { revision: number; returnId: string; source: ReplySource | null }

export function latestClaim(db: DatabaseSync, replyId: string): SavedClaim | null {
  const row = db.prepare('SELECT * FROM returned_thread_claims WHERE reply_id=? ORDER BY revision DESC LIMIT 1').get(replyId);
  return row ? {
    revision: asNumber(row.revision), returnId: asString(row.return_id),
    source: row.source_kind === null ? null : row.source_kind === 'other' ? { kind: 'other', label: asString(row.source_label) } : { kind: 'author' },
  } : null;
}

export function saveClaim(db: DatabaseSync, replyId: string, { revision, returnId, source }: SavedClaim): void {
  db.prepare(`INSERT INTO returned_thread_claims(reply_id,revision,return_id,source_kind,source_label,actor,recorded_at)
    VALUES (?,?,?,?,?,'本机编辑',?)`).run(replyId, revision, returnId, source?.kind ?? null,
    source?.kind === 'other' ? source.label : null, new Date().toISOString());
}

/** The passage as the sent revision still holds it, or null. */
export function revisionBlockText(db: DatabaseSync, scope: DeliveryScope, blockId: string): string | null {
  const row = db.prepare('SELECT text FROM manuscript_block_versions WHERE revision_id=? AND block_id=?').get(scope.revisionId, blockId);
  return row ? asString(row.text) : null;
}
