import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryKey, DeliveryRef, DeliveryScope, OutlineReceipt } from '../shared/protocol/delivery-drafts.js';
import type { EditorialContentPin } from '../shared/protocol/editorial-content.js';
import { appendOnly } from './append-only.js';
import { canonicalRecord } from './analysis/canonical.js';
import type { DraftContent } from './delivery-draft-edit.js';
import { asNumber, asString, requireStore, sha256 } from './store-records.js';

/** A draft version is neither a manuscript nor a production document. No writes to either history. */
export const DELIVERY_DRAFT_SCHEMA_SQL = {
  delivery_draft_versions: `CREATE TABLE delivery_draft_versions (
    draft_id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(book_id),
    revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id),
    run_id TEXT NOT NULL,
    view TEXT NOT NULL CHECK(view IN ('outline','chapter','proof')),
    audience TEXT NOT NULL CHECK(audience IN ('author','editorial')),
    version INTEGER NOT NULL CHECK(version >= 0),
    ledger_revision INTEGER NOT NULL CHECK(ledger_revision >= 1),
    undo_version INTEGER CHECK(undo_version >= 0 AND undo_version < version),
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    created_at TEXT NOT NULL,
    UNIQUE(book_id,revision_id,run_id,view,audience,version)
  ) STRICT`,
  // ADR 0039. The native choice freezes and approves one exact DOCX in one transaction.
  author_outline_exports: `CREATE TABLE author_outline_exports (
    export_id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES delivery_draft_versions(draft_id),
    approval_id TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL CHECK(actor = '本机编辑'),
    format TEXT NOT NULL CHECK(format = 'docx'),
    review_digest TEXT NOT NULL CHECK(length(review_digest) = 64),
    destination TEXT NOT NULL,
    file_name TEXT NOT NULL,
    disposition TEXT NOT NULL CHECK(disposition IN ('create','replace')),
    replaces_sha256 TEXT,
    payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256) = 64),
    payload_bytes INTEGER NOT NULL CHECK(payload_bytes > 0),
    approved_at TEXT NOT NULL
  ) STRICT`,
  author_outline_receipts: `CREATE TABLE author_outline_receipts (
    export_id TEXT PRIMARY KEY REFERENCES author_outline_exports(export_id),
    outcome TEXT NOT NULL CHECK(outcome IN ('created','replaced','failed','ambiguous')),
    failure_code TEXT,
    recorded_at TEXT NOT NULL,
    CHECK((outcome IN ('failed','ambiguous')) = (failure_code IS NOT NULL))
  ) STRICT`,
  author_outline_deliveries: `CREATE TABLE author_outline_deliveries (
    export_id TEXT PRIMARY KEY REFERENCES author_outline_receipts(export_id),
    actor TEXT NOT NULL CHECK(actor = '本机编辑'),
    delivered_at TEXT NOT NULL
  ) STRICT`,
} as const;

export const DELIVERY_DRAFT_TRIGGER_SQL = appendOnly(Object.fromEntries(
  Object.keys(DELIVERY_DRAFT_SCHEMA_SQL).map(table => [table, 'DELIVERY_HISTORY_IMMUTABLE']),
));

/** The global schema owner invokes this once inside its installation transaction. */
export function installDeliveryDraftSchema(db: DatabaseSync): void {
  for (const sql of [...Object.values(DELIVERY_DRAFT_SCHEMA_SQL), ...Object.values(DELIVERY_DRAFT_TRIGGER_SQL)]) db.exec(sql);
}

export interface SavedDraft {
  id: string;
  version: number;
  ledgerRevision: number;
  undoVersion: number | null;
  content: DraftContent;
}

const match = 'book_id=? AND revision_id=? AND run_id=? AND view=? AND audience=?';
function identity(key: DeliveryKey) {
  return [key.bookId, key.revisionId, key.runId, key.view, key.audience];
}

export function loadDraft(db: DatabaseSync, key: DeliveryKey, version?: number): SavedDraft | null {
  const row = db.prepare(`SELECT * FROM delivery_draft_versions WHERE ${match}
    ${version === undefined ? 'ORDER BY version DESC LIMIT 1' : 'AND version=?'}`)
    .get(...identity(key), ...(version === undefined ? [] : [version]));
  if (!row) return null;
  const json = asString(row.canonical_json);
  requireStore(sha256(json) === row.sha256, 'DELIVERY_DRAFT_DAMAGED', '草稿记录不完整，请恢复后再打开。');
  return {
    id: asString(row.draft_id), version: asNumber(row.version), ledgerRevision: asNumber(row.ledger_revision),
    undoVersion: row.undo_version === null ? null : asNumber(row.undo_version),
    content: JSON.parse(json) as DraftContent,
  };
}

/** Older drafts kept the entire pin. Only compare its digest; the Run owns the snapshot. */
export function deliveryPinDigest(db: DatabaseSync, scope: DeliveryScope): string | null {
  const row = db.prepare(`SELECT coalesce(json_extract(canonical_json, '$.pinDigest'),
    json_extract(canonical_json, '$.pin.digest')) AS digest FROM delivery_draft_versions
    WHERE book_id=? AND revision_id=? AND run_id=? AND version=0 ORDER BY rowid LIMIT 1`)
    .get(scope.bookId, scope.revisionId, scope.runId);
  if (!row) return null;
  requireStore(row.digest, 'DELIVERY_PIN_MISSING', '这份草稿没有保存模板版本，请核对交付记录。');
  return asString(row.digest);
}

export function appendDraft(db: DatabaseSync, ref: DeliveryRef, undoVersion: number | null, content: DraftContent, pin: EditorialContentPin) {
  const record = canonicalRecord({ members: content.members, groups: content.groups, pinDigest: pin.digest });
  db.prepare(`INSERT INTO delivery_draft_versions
    (draft_id,book_id,revision_id,run_id,view,audience,version,ledger_revision,undo_version,canonical_json,sha256,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), ...identity(ref.key), ref.version, ref.ledgerRevision, undoVersion,
    record.json, record.digest, new Date().toISOString());
}

export function outlineReceipts(db: DatabaseSync, key: DeliveryKey): OutlineReceipt[] {
  if (key.audience !== 'author' || key.view !== 'outline') return [];
  return db.prepare(`SELECT e.export_id, d.version, e.file_name, e.approved_at, r.outcome, r.recorded_at, a.delivered_at
    FROM delivery_draft_versions d JOIN author_outline_exports e USING(draft_id)
    LEFT JOIN author_outline_receipts r USING(export_id) LEFT JOIN author_outline_deliveries a USING(export_id)
    WHERE ${match} ORDER BY e.rowid DESC`).all(...identity(key)).map(row => ({
    exportId: asString(row.export_id), version: asNumber(row.version), fileName: asString(row.file_name),
    outcome: (row.outcome ?? 'ambiguous') as OutlineReceipt['outcome'],
    recordedAt: asString(row.recorded_at ?? row.approved_at),
    deliveredAt: row.delivered_at === null ? null : asString(row.delivered_at),
  }));
}
