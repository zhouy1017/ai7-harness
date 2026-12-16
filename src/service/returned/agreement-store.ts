import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryScope } from '../../shared/protocol/delivery-drafts.js';
import type { AgreementEntry, AgreementRef } from '../../shared/protocol/returned-agreement.js';
import { canonicalRecord } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import { asString, requireStore, sha256, type SqlRow } from '../store-records.js';

/** Both tables are Book-owned through the delivered export. The sent words, members, anchors and
 * frozen ledger revision stay with that immutable export. A claim correction appends a new claim. */
export const RETURNED_AGREEMENT_SCHEMA_SQL = {
  returned_agreement_revisions: `CREATE TABLE returned_agreement_revisions (
    export_id TEXT NOT NULL REFERENCES author_outline_deliveries(export_id),
    thread_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision >= 1),
    client_command_id TEXT NOT NULL UNIQUE,
    request_sha256 TEXT NOT NULL CHECK(length(request_sha256) = 64),
    reply_id TEXT UNIQUE,
    claim_revision INTEGER,
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    PRIMARY KEY(export_id,thread_id,revision),
    CHECK((reply_id IS NULL) = (claim_revision IS NULL)),
    FOREIGN KEY(reply_id,claim_revision) REFERENCES returned_thread_claims(reply_id,revision)
  ) STRICT`,
  returned_agreement_acknowledgements: `CREATE TABLE returned_agreement_acknowledgements (
    export_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    change_id TEXT NOT NULL CHECK(length(change_id) = 64),
    actor TEXT NOT NULL CHECK(actor = '本机编辑'),
    recorded_at TEXT NOT NULL,
    PRIMARY KEY(export_id,thread_id,change_id),
    FOREIGN KEY(export_id,thread_id,revision) REFERENCES returned_agreement_revisions(export_id,thread_id,revision)
  ) STRICT`,
} as const;

export const RETURNED_AGREEMENT_TRIGGER_SQL = appendOnly(Object.fromEntries(
  Object.keys(RETURNED_AGREEMENT_SCHEMA_SQL).map((table) => [table, 'AGREEMENT_HISTORY_IMMUTABLE']),
));

/** Called by the schema owner inside the installation transaction, after the returned threads. */
export function installReturnedAgreementSchema(db: DatabaseSync): void {
  for (const sql of [...Object.values(RETURNED_AGREEMENT_SCHEMA_SQL), ...Object.values(RETURNED_AGREEMENT_TRIGGER_SQL)]) db.exec(sql);
}

export type SavedEntry = Omit<AgreementEntry, 'sourceProblem'>;

function saved(row: SqlRow): SavedEntry {
  const json = asString(row.canonical_json);
  requireStore(sha256(json) === row.sha256, 'AGREEMENT_DAMAGED', '协商历史不完整，请恢复本书数据后再打开。');
  return JSON.parse(json) as SavedEntry;
}

export function history(db: DatabaseSync, { exportId, threadId }: AgreementRef): SavedEntry[] {
  return db.prepare('SELECT * FROM returned_agreement_revisions WHERE export_id=? AND thread_id=? ORDER BY revision')
    .all(exportId, threadId).map(saved);
}

export function currentEntries(db: DatabaseSync, { bookId, revisionId, runId }: DeliveryScope) {
  return db.prepare(`SELECT r.* FROM delivery_draft_versions d JOIN author_outline_exports e USING(draft_id)
    JOIN returned_agreement_revisions r USING(export_id)
    WHERE d.book_id=? AND d.revision_id=? AND d.run_id=? AND NOT EXISTS (
      SELECT 1 FROM returned_agreement_revisions n WHERE n.export_id=r.export_id AND n.thread_id=r.thread_id AND n.revision>r.revision
    ) ORDER BY r.rowid`).all(bookId, revisionId, runId).map((row) => ({
    exportId: asString(row.export_id), threadId: asString(row.thread_id), entry: saved(row),
  }));
}

export function repeated(db: DatabaseSync, commandId: string, replyId: string | null, digest: string): boolean {
  const prior = db.prepare('SELECT request_sha256 FROM returned_agreement_revisions WHERE client_command_id=? OR reply_id=?')
    .all(commandId, replyId);
  requireStore(prior.every((row) => row.request_sha256 === digest), 'AGREEMENT_CONFLICT',
    '这次操作或回复已有不同的记录，未覆盖。请核对协商历史和来源。');
  return prior.length > 0;
}

export function appendEntry(db: DatabaseSync, { exportId, threadId }: AgreementRef, commandId: string, digest: string, entry: SavedEntry) {
  const claim = entry.source.kind === 'reply' ? entry.source : null;
  const record = canonicalRecord(entry);
  db.prepare(`INSERT INTO returned_agreement_revisions
    (export_id,thread_id,revision,client_command_id,request_sha256,reply_id,claim_revision,canonical_json,sha256)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(exportId, threadId, entry.revision, commandId, digest, claim?.replyId ?? null,
    claim?.revision ?? null, record.json, record.digest);
}

export function acknowledged(db: DatabaseSync, { exportId, threadId }: AgreementRef): Set<string> {
  return new Set(db.prepare('SELECT change_id FROM returned_agreement_acknowledgements WHERE export_id=? AND thread_id=?')
    .all(exportId, threadId).map((row) => asString(row.change_id)));
}

export function acknowledge(db: DatabaseSync, { exportId, threadId }: AgreementRef, revision: number, changeId: string): void {
  db.prepare(`INSERT INTO returned_agreement_acknowledgements (export_id,thread_id,revision,change_id,actor,recorded_at)
    VALUES (?,?,?,?,'本机编辑',?)`).run(exportId, threadId, revision, changeId, new Date().toISOString());
}
