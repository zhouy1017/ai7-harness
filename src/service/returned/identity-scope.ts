import type { DatabaseSync } from 'node:sqlite';
import type { ReturnedIdentityComparison, ReturnedIdentityRefusal, ReturnedIdentitySources, ReturnedRefusalCode, ReturnedTraceGap } from '../../shared/protocol/returned-identity.js';
import { loadDraft } from '../delivery-draft-store.js';
import { safeDisplayName } from '../import-review-records.js';
import { blockDigest } from '../manuscript/command-history.js';
import { asNumber, asString, StoreError } from '../store-records.js';
import type { RevisionBlock } from './identity-text.js';

/**
 * Which records may be compared at all (Issue #1903): one delivered author file of this Book's primary Manuscript, and one later
 * revision of the same branch. Every statement reads; a record that does not belong is refused before its text is used.
 */
export class ReturnedRefusal extends Error {
  constructor(readonly refusal: ReturnedIdentityRefusal) { super(refusal.reason); this.name = 'ReturnedRefusal'; }
}

const REIMPORT = '请在本书重新导入返稿，再选这次导入。';
const REFUSALS: Readonly<Record<ReturnedRefusalCode, readonly [reason: string, recovery: string]>> = {
  'delivery-not-found': ['本书没有这份作者提纲的导出记录。', '请打开本书，从它的送达记录中选择。'],
  'not-delivered': ['这份作者提纲没有成功导出并登记送达，不能作为上一稿的依据。', '请先核对导出结果并登记送达，或改选确实送达的一次。'],
  'delivered-text-missing': ['送达时的稿次已无法完整读取，不能用现在的文字代替。', '请恢复含有该稿次的数据后重试。'],
  'old-ledger-missing': ['找不到这次送达所用的审阅底账，或它早于送达时的修订。', '请恢复含有该底账的数据后重试。'],
  'subject-not-found': ['送达所用的底账中没有所选的项目。', '请从这份底账中重新选择。'],
  'return-not-found': ['本书没有这次重新导入的记录。', REIMPORT],
  'return-other-manuscript': ['这次导入或稿次不属于本书的主稿件及同一分支。', REIMPORT],
  'return-before-delivery': ['这一稿早于所选的送达，不可能是它的返稿。', '请改选较早的送达，或选送达之后导入的稿件。'],
  'returned-text-missing': ['返稿的稿次不存在或无法完整读取。', '请恢复数据，或重新导入返稿。'],
  'target-not-from-return': ['所选稿次不是从这次返稿而来。', '请选这次导入得到的稿次，或在它之后修改的稿次。'],
  'new-review-mismatch': ['所选审阅不是对这一返稿稿次的新审阅，或还没有底账。', '请选对这一稿次完成的审阅，或先补检。'],
  'record-damaged': ['有记录与保存时不一致，没有给出对照。', '请恢复数据后重试；原底账与决定没有改动。'],
};

export function refusalOf(code: ReturnedRefusalCode): ReturnedIdentityRefusal {
  const [reason, recovery] = REFUSALS[code];
  return { status: 'refused', code, reason, recovery };
}
export function refuse(code: ReturnedRefusalCode): never { throw new ReturnedRefusal(refusalOf(code)); }
function requireScope(condition: unknown, code: ReturnedRefusalCode): asserts condition { if (!condition) refuse(code); }

export interface SavedRevision { readonly revisionId: string; readonly label: string; readonly ordinal: number; readonly blocks: ReadonlyArray<RevisionBlock> }
export interface DeliveredScope {
  readonly bookId: string; readonly manuscriptId: string; readonly branchId: string; readonly exportId: string; readonly deliveredAt: string;
  readonly reviewRunId: string; readonly ledgerRevision: number; readonly revision: SavedRevision;
}

/** One whole revision as it was saved: every paragraph in place and under its own digest, or nothing. */
function savedRevision(db: DatabaseSync, manuscriptId: string, branchId: string, revisionId: string, missing: ReturnedRefusalCode): SavedRevision {
  const row = db.prepare('SELECT manuscript_id, branch_id, revision_label, ordinal FROM manuscript_revisions WHERE revision_id = ?').get(revisionId);
  requireScope(row !== undefined, missing);
  requireScope(row.manuscript_id === manuscriptId && row.branch_id === branchId, 'return-other-manuscript');
  const blocks = db.prepare('SELECT block_id, position, kind, level, text, digest FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position').all(revisionId).map((block, index) => {
    const read = { blockId: asString(block.block_id), position: asNumber(block.position), kind: asString(block.kind) as Parameters<typeof blockDigest>[0],
      level: block.level === null ? null : asNumber(block.level), text: asString(block.text) };
    requireScope(read.position === index + 1 && blockDigest(read.kind, read.level, read.text) === block.digest, missing);
    return read;
  });
  requireScope(blocks.length > 0, missing);
  return { revisionId, label: asString(row.revision_label), ordinal: asNumber(row.ordinal), blocks };
}

/** Delivered means a successful export that the editor then recorded as delivered. A saved draft or an export alone is neither. */
export function deliveredScope(db: DatabaseSync, bookId: string, exportId: string): DeliveredScope {
  const row = db.prepare(`SELECT d.draft_id, d.version, d.revision_id, d.run_id, d.ledger_revision, r.outcome, a.delivered_at, m.manuscript_id, v.branch_id
    FROM author_outline_exports e JOIN delivery_draft_versions d USING(draft_id)
    JOIN manuscript_revisions v ON v.revision_id = d.revision_id JOIN manuscripts m ON m.manuscript_id = v.manuscript_id AND m.book_id = d.book_id AND m.role = 'primary'
    LEFT JOIN author_outline_receipts r USING(export_id) LEFT JOIN author_outline_deliveries a USING(export_id)
    WHERE e.export_id = ? AND d.book_id = ? AND d.view = 'outline' AND d.audience = 'author'`).get(exportId, bookId);
  requireScope(row !== undefined, 'delivery-not-found');
  requireScope((row.outcome === 'created' || row.outcome === 'replaced') && row.delivered_at !== null, 'not-delivered');
  const revisionId = asString(row.revision_id), reviewRunId = asString(row.run_id), manuscriptId = asString(row.manuscript_id), branchId = asString(row.branch_id);
  // The draft's owner refuses a version that no longer matches its digest.
  requireScope(loadDraft(db, { bookId, revisionId, runId: reviewRunId, view: 'outline', audience: 'author' }, asNumber(row.version))?.id === row.draft_id, 'record-damaged');
  return { bookId, manuscriptId, branchId, exportId, deliveredAt: asString(row.delivered_at), reviewRunId, ledgerRevision: asNumber(row.ledger_revision),
    revision: savedRevision(db, manuscriptId, branchId, revisionId, 'delivered-text-missing') };
}

/** Whether `revisionId` was made from `ancestorId`. A restored version continues the one it restored, so later is not enough. */
function madeFrom(db: DatabaseSync, revisionId: string, ancestorId: string): boolean {
  return db.prepare(`WITH RECURSIVE line(id) AS (SELECT ? UNION SELECT r.parent_revision_id FROM line JOIN manuscript_revisions r ON r.revision_id = line.id WHERE r.parent_revision_id IS NOT NULL)
    SELECT 1 FROM line WHERE id = ?`).get(revisionId, ancestorId) !== undefined;
}

const GAPS: Readonly<Record<ReturnedTraceGap, string>> = {
  'no-import-record': '没有指明是哪次重新导入带回的稿件。',
  'lineage-unconfirmed': '重新导入时没有确认来源关系。',
  'lineage-elsewhere': '重新导入时选定的来源版本不是送达稿所用的来源。',
  'delivered-not-ancestor': '返稿导入时的工作稿不是从送达的稿次而来。',
  'later-delivery': '送达之后、返稿之前，本书还送达过另一稿或另一次审阅。',
};

export interface ReturnedScope { readonly revision: SavedRevision; readonly importedAt: string | null; readonly trace: ReturnedIdentityComparison['trace'] }

/** The returned revision, and how far the import's own records go towards this delivery. */
export function returnedScope(db: DatabaseSync, delivered: DeliveredScope, revisionId: string, reimportRecordId: string | null): ReturnedScope {
  const revision = savedRevision(db, delivered.manuscriptId, delivered.branchId, revisionId, 'returned-text-missing');
  requireScope(revision.ordinal >= delivered.revision.ordinal, 'return-before-delivery');
  if (reimportRecordId === null) return { revision, importedAt: null, trace: traceOf(['no-import-record']) };
  const row = db.prepare(`SELECT r.manuscript_id, r.branch_id, r.imported_at, r.previous_revision_id, r.lineage_status, coalesce(r.resulting_revision_id, r.previous_revision_id) revision_id, c.lineage_revision_id
    FROM manuscript_reimport_records r JOIN manuscript_reimport_comparisons c USING(comparison_id) WHERE r.reimport_record_id = ? AND r.book_id = ?`).get(reimportRecordId, delivered.bookId);
  requireScope(row !== undefined, 'return-not-found');
  requireScope(row.manuscript_id === delivered.manuscriptId && row.branch_id === delivered.branchId, 'return-other-manuscript');
  const importedAt = asString(row.imported_at);
  requireScope(importedAt > delivered.deliveredAt, 'return-before-delivery');
  requireScope(madeFrom(db, revisionId, asString(row.revision_id)), 'target-not-from-return');
  const later = db.prepare(`SELECT 1 FROM author_outline_deliveries a JOIN author_outline_exports e USING(export_id) JOIN delivery_draft_versions d USING(draft_id)
    WHERE d.book_id = ? AND a.delivered_at >= ? AND a.delivered_at <= ? AND (d.revision_id <> ? OR d.run_id <> ?) LIMIT 1`)
    .get(delivered.bookId, delivered.deliveredAt, importedAt, delivered.revision.revisionId, delivered.reviewRunId);
  const gaps: ReturnedTraceGap[] = [];
  if (row.lineage_status !== 'verified' || row.lineage_revision_id === null) gaps.push('lineage-unconfirmed');
  else if (!madeFrom(db, delivered.revision.revisionId, asString(row.lineage_revision_id))) gaps.push('lineage-elsewhere');
  if (!madeFrom(db, asString(row.previous_revision_id), delivered.revision.revisionId)) gaps.push('delivered-not-ancestor');
  if (later !== undefined) gaps.push('later-delivery');
  return { revision, importedAt, trace: traceOf(gaps) };
}

const traceOf = (codes: ReadonlyArray<ReturnedTraceGap>): ReturnedIdentityComparison['trace'] =>
  codes.length === 0 ? { state: 'import-consistent', gaps: [] } : { state: 'unproven', gaps: codes.map((code) => ({ code, detail: GAPS[code] })) };

/** What the editor can choose between: this Book's recorded deliveries and the manuscripts imported again, newest first. */
export function returnedSources(db: DatabaseSync, bookId: string): ReturnedIdentitySources {
  return {
    deliveries: db.prepare(`SELECT e.export_id, e.file_name, a.delivered_at, d.revision_id, v.revision_label, d.run_id
      FROM author_outline_deliveries a JOIN author_outline_receipts r USING(export_id) JOIN author_outline_exports e USING(export_id) JOIN delivery_draft_versions d USING(draft_id)
      JOIN manuscript_revisions v ON v.revision_id = d.revision_id JOIN manuscripts m ON m.manuscript_id = v.manuscript_id AND m.book_id = d.book_id AND m.role = 'primary'
      WHERE d.book_id = ? AND r.outcome IN ('created', 'replaced') ORDER BY a.delivered_at DESC, e.export_id`).all(bookId).map((row) => ({ exportId: asString(row.export_id), fileName: asString(row.file_name),
      deliveredAt: asString(row.delivered_at), revisionId: asString(row.revision_id), revisionLabel: asString(row.revision_label), reviewRunId: asString(row.run_id) })),
    // Identical files share a source version. The receipt identifies which provenance recorded this return's name.
    returns: db.prepare(`SELECT r.reimport_record_id, r.imported_at, r.lineage_status, p.sanitized_identity, v.revision_id, v.revision_label
      FROM manuscript_reimport_records r
      JOIN import_commits c ON c.commit_id = r.commit_id AND c.operation_kind = 'manuscript-reimport'
        AND json_valid(c.result_json) AND json_extract(c.result_json, '$.reimportRecordId') = r.reimport_record_id
        AND json_extract(c.result_json, '$.provenanceId') = r.provenance_id
        AND json_extract(c.result_json, '$.sourceVersionId') = r.source_version_id
      JOIN source_versions s ON s.source_version_id = r.source_version_id AND s.book_id = r.book_id
      JOIN source_provenance p ON p.provenance_id = r.provenance_id AND p.source_version_id = r.source_version_id
        AND json_extract(c.result_json, '$.source.displayName') = p.sanitized_identity
      JOIN manuscripts m ON m.manuscript_id = r.manuscript_id AND m.book_id = r.book_id AND m.role = 'primary'
      JOIN manuscript_revisions v ON v.revision_id = coalesce(r.resulting_revision_id, r.previous_revision_id)
      WHERE r.book_id = ? ORDER BY r.imported_at DESC, r.reimport_record_id`).all(bookId).flatMap((row) => {
        let fileName: string;
        try { fileName = safeDisplayName(asString(row.sanitized_identity)); }
        catch (error) {
          if (error instanceof StoreError && error.code === 'SOURCE_IDENTITY_INVALID') return [];
          throw error;
        }
        return [{ reimportRecordId: asString(row.reimport_record_id), fileName, importedAt: asString(row.imported_at),
          revisionId: asString(row.revision_id), revisionLabel: asString(row.revision_label), lineageConfirmed: row.lineage_status === 'verified' }];
      }),
  };
}
