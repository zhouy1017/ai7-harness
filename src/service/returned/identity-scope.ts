import type { DatabaseSync } from 'node:sqlite';
import type { ReturnedIdentityComparison, ReturnedIdentityRefusal, ReturnedIdentitySources, ReturnedRefusalCode, ReturnedTraceGap } from '../../shared/protocol/returned-identity.js';
import { loadDraft } from '../delivery-draft-store.js';
import { commitRequestFingerprint, createReimportReviewDigest, MANUSCRIPT_REIMPORT_RECORD_SCHEMA, safeDisplayName, storedSourceProjection } from '../import-review-records.js';
import { blockDigest } from '../manuscript/command-history.js';
import { asNumber, asString, canonicalJson, sha256, type SqlRow, StoreError } from '../store-records.js';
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

/** Bind the saved comparison to the review the editor committed, even if the same source was selected again later. */
function checkedReimport(row: SqlRow) {
  const manuscript = { bookId: asString(row.book_id), manuscriptId: asString(row.manuscript_id), branchId: asString(row.branch_id) };
  const draftId = asString(row.draft_id), version = asNumber(row.draft_version), commitId = asString(row.commit_id);
  const previousRevisionId = asString(row.previous_revision_id), sourceVersionId = asString(row.source_version_id);
  const lineage = row.lineage_status === 'verified'
    ? { status: 'verified', sourceVersionId: asString(row.lineage_source_version_id), revisionId: asString(row.lineage_revision_id), comparisonKind: 'three-way' } as const
    : { status: 'unconfirmed', sourceVersionId: null, revisionId: null, comparisonKind: 'two-way' } as const;
  const reuseSourceVersionId = row.reviewed_reuse_source_version_id === null ? null : sourceVersionId;
  const sourceVersionDisposition = reuseSourceVersionId === null ? 'created' : 'reused-same-book';
  const comparisonDigest = asString(row.comparison_digest), resolutionDigest = asString(row.resolution_digest);
  const reviewDigest = createReimportReviewDigest({
    draftId, version, objectDigest: asString(row.object_digest), sourceDigest: asString(row.source_digest),
    contentDigest: asString(row.content_digest), structureDigest: asString(row.structure_digest), parserIdentity: asString(row.parser_identity),
  }, {
    ...manuscript, stableIdentity: asString(row.stable_identity), bookStateDigest: asString(row.reviewed_book_state_digest),
    checkpoint: { ...manuscript, revisionId: previousRevisionId, revisionLabel: asString(row.checkpoint_revision_label),
      revisionDigest: asString(row.checkpoint_revision_digest), journalSequence: asNumber(row.checkpoint_journal_sequence),
      createdForDirtyJournal: row.checkpoint_created_for_dirty_journal === 1 },
    lineage, sourceVersionDisposition, reuseSourceVersionId,
  }, comparisonDigest, resolutionDigest, row.degradation_accepted === 1 ? 'accepted-complete-set' : 'not-required-clean-import');
  if (reviewDigest !== row.review_digest ||
    commitRequestFingerprint('manuscript-reimport', { draftId, expectedDraftVersion: version, reviewDigest, commitId }) !== row.request_fingerprint) return null;

  const facts = { ...manuscript, commitId, reimportRecordId: asString(row.reimport_record_id), importedAt: asString(row.imported_at),
    sourceVersionId, provenanceId: asString(row.provenance_id), previousRevisionId, resultingRevisionId: row.resulting_revision_id,
    resultKind: row.result_kind, lineageStatus: lineage.status, comparisonKind: lineage.comparisonKind, comparisonDigest, resolutionDigest };
  const digest = sha256(canonicalJson({ schema: MANUSCRIPT_REIMPORT_RECORD_SCHEMA, ...facts, resultLabel: row.result_label,
    lineageSourceVersionId: lineage.sourceVersionId, fidelityReviewId: row.fidelity_review_id, degradationDecisionId: row.degradation_decision_id }));
  if (digest !== row.record_digest) return null;
  // Identical files share a source version. Only this submission's provenance supplies its display name.
  const source = storedSourceProjection(row);
  if (row.result_json !== canonicalJson({ ...facts, completionLabel: row.result_label, sourceVersionDisposition, source,
    lineageLabel: lineage.status === 'verified' ? '来源关系已确认' : '来源关系未确认' })) return null;
  return { manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId, previousRevisionId, lineageRevisionId: lineage.revisionId,
    entry: { reimportRecordId: facts.reimportRecordId, fileName: safeDisplayName(source.displayName), importedAt: facts.importedAt,
      revisionId: asString(row.revision_id), revisionLabel: asString(row.revision_label), lineageConfirmed: lineage.status === 'verified' } };
}

/** Both the picker and a caller holding an ID need the same evidence. Only a changed import creates a new revision. */
function reimports(db: DatabaseSync, bookId: string, recordId?: string) {
  const rows = db.prepare(`SELECT r.*, b.stable_identity, i.draft_id, i.request_fingerprint, i.review_digest, i.result_json,
      d.draft_version, d.reviewed_book_state_digest, d.reviewed_reuse_source_version_id, c.degradation_accepted,
      c.checkpoint_revision_label, c.checkpoint_revision_digest, c.checkpoint_journal_sequence, c.checkpoint_created_for_dirty_journal,
      c.lineage_revision_id, v.revision_id, v.revision_label, p.sanitized_identity display_name, o.byte_length,
      s.object_digest, s.source_digest, s.content_digest, s.structure_digest, s.parser_identity, s.format, s.working_object_digest, s.converter_identity
    FROM manuscript_reimport_records r
    JOIN books b ON b.book_id = r.book_id
    JOIN manuscripts m ON m.manuscript_id = r.manuscript_id AND m.book_id = r.book_id AND m.role = 'primary'
    JOIN manuscript_branches mb ON mb.branch_id = r.branch_id AND mb.manuscript_id = m.manuscript_id
    JOIN import_commits i ON i.commit_id = r.commit_id AND i.operation_kind = 'manuscript-reimport' AND i.committed_at = r.imported_at
    JOIN import_drafts d ON d.draft_id = i.draft_id AND d.state = 'committed' AND d.committed_commit_id = i.commit_id
      AND d.committed_at = i.committed_at AND d.draft_version = i.expected_draft_version AND d.review_digest = i.review_digest
      AND d.reviewed_relationship = 'reimport' AND d.reviewed_target_kind = 'existing-book' AND d.reviewed_existing_book_id = r.book_id
      AND d.reviewed_manuscript_id = r.manuscript_id AND d.reviewed_branch_id = r.branch_id AND d.reviewed_checkpoint_revision_id = r.previous_revision_id
      AND d.reviewed_lineage_status = r.lineage_status AND d.reviewed_lineage_source_version_id IS r.lineage_source_version_id
      AND (d.reviewed_reuse_source_version_id IS NULL OR d.reviewed_reuse_source_version_id = r.source_version_id)
    JOIN manuscript_reimport_comparisons c ON c.comparison_id = r.comparison_id AND c.draft_id = d.draft_id
      AND c.manuscript_id = r.manuscript_id AND c.branch_id = r.branch_id AND c.checkpoint_revision_id = r.previous_revision_id
      AND c.lineage_status = r.lineage_status AND c.lineage_source_version_id IS r.lineage_source_version_id
      AND c.comparison_kind = r.comparison_kind AND c.comparison_digest = r.comparison_digest AND c.resolution_digest = r.resolution_digest
      AND c.unresolved_mappings = 0 AND (c.changed_mappings > 0 OR c.staged_block_count <> c.checkpoint_block_count) = (r.result_kind = 'changed')
    JOIN source_versions s ON s.source_version_id = r.source_version_id AND s.book_id = r.book_id AND s.object_digest = d.object_digest
      AND s.source_digest = c.staged_source_digest AND s.content_digest = c.staged_content_digest
      AND s.structure_digest = c.staged_structure_digest AND s.parser_identity = c.staged_parser_identity
    JOIN content_objects o ON o.object_digest = s.object_digest
    JOIN source_provenance p ON p.provenance_id = r.provenance_id AND p.source_version_id = s.source_version_id
      AND p.parser_identity = s.parser_identity AND p.recorded_at = d.staged_at AND p.sanitized_identity = d.display_name
    JOIN manuscript_revisions prev ON prev.revision_id = r.previous_revision_id AND prev.manuscript_id = m.manuscript_id AND prev.branch_id = mb.branch_id
      AND prev.revision_digest = c.checkpoint_revision_digest AND prev.revision_label = c.checkpoint_revision_label
    JOIN manuscript_revisions v ON v.revision_id = coalesce(r.resulting_revision_id, r.previous_revision_id)
      AND v.manuscript_id = m.manuscript_id AND v.branch_id = mb.branch_id
      AND (r.result_kind = 'no-change' OR (v.parent_revision_id = prev.revision_id AND v.ordinal = prev.ordinal + 1
        AND v.created_at = r.imported_at AND v.source_version_id = s.source_version_id))
    LEFT JOIN manuscript_revisions base ON base.revision_id = c.lineage_revision_id AND base.revision_digest = c.lineage_revision_digest
      AND base.manuscript_id = m.manuscript_id AND base.branch_id = mb.branch_id
    WHERE r.book_id = ? ${recordId === undefined ? '' : 'AND r.reimport_record_id = ?'}
      -- A prior import proves the selected source/revision pair. A no-change import kept its checkpoint.
      AND ((r.lineage_status = 'unconfirmed' AND c.lineage_revision_digest IS NULL)
        OR EXISTS (SELECT 1 FROM manuscript_import_records original
          WHERE original.book_id = r.book_id AND original.manuscript_id = r.manuscript_id
            AND original.source_version_id = c.lineage_source_version_id AND original.resulting_revision_id = base.revision_id)
        OR EXISTS (SELECT 1 FROM manuscript_reimport_records prior
          WHERE prior.book_id = r.book_id AND prior.manuscript_id = r.manuscript_id AND prior.branch_id = r.branch_id
            AND prior.reimport_record_id <> r.reimport_record_id AND prior.source_version_id = c.lineage_source_version_id
            AND coalesce(prior.resulting_revision_id, prior.previous_revision_id) = base.revision_id))
    ORDER BY r.imported_at DESC, r.reimport_record_id`).all(...(recordId === undefined ? [bookId] : [bookId, recordId]));
  return rows.flatMap((row) => {
    try { return checkedReimport(row) ?? []; }
    catch (error) {
      if (error instanceof StoreError) return [];
      throw error;
    }
  });
}

/** The returned revision, and how far the import's own records go towards this delivery. */
export function returnedScope(db: DatabaseSync, delivered: DeliveredScope, revisionId: string, reimportRecordId: string | null): ReturnedScope {
  const revision = savedRevision(db, delivered.manuscriptId, delivered.branchId, revisionId, 'returned-text-missing');
  requireScope(revision.ordinal >= delivered.revision.ordinal, 'return-before-delivery');
  if (reimportRecordId === null) return { revision, importedAt: null, trace: traceOf(['no-import-record']) };
  requireScope(typeof reimportRecordId === 'string', 'return-not-found');
  const [record] = reimports(db, delivered.bookId, reimportRecordId);
  if (!record) {
    const present = db.prepare('SELECT 1 FROM manuscript_reimport_records WHERE book_id = ? AND reimport_record_id = ?').get(delivered.bookId, reimportRecordId);
    refuse(present ? 'record-damaged' : 'return-not-found');
  }
  requireScope(record.manuscriptId === delivered.manuscriptId && record.branchId === delivered.branchId, 'return-other-manuscript');
  const { importedAt } = record.entry;
  requireScope(importedAt > delivered.deliveredAt, 'return-before-delivery');
  requireScope(madeFrom(db, revisionId, record.entry.revisionId), 'target-not-from-return');
  const later = db.prepare(`SELECT 1 FROM author_outline_deliveries a JOIN author_outline_exports e USING(export_id) JOIN delivery_draft_versions d USING(draft_id)
    WHERE d.book_id = ? AND a.delivered_at >= ? AND a.delivered_at <= ? AND (d.revision_id <> ? OR d.run_id <> ?) LIMIT 1`)
    .get(delivered.bookId, delivered.deliveredAt, importedAt, delivered.revision.revisionId, delivered.reviewRunId);
  const gaps: ReturnedTraceGap[] = [];
  if (record.lineageRevisionId === null) gaps.push('lineage-unconfirmed');
  else if (!madeFrom(db, delivered.revision.revisionId, record.lineageRevisionId)) gaps.push('lineage-elsewhere');
  if (!madeFrom(db, record.previousRevisionId, delivered.revision.revisionId)) gaps.push('delivered-not-ancestor');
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
    returns: reimports(db, bookId).map(({ entry }) => entry),
  };
}
