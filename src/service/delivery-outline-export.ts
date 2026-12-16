import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthorOutlinePreview, ChooseAuthorOutlineInput, OutlineReceipt } from '../shared/protocol/delivery-drafts.js';
import { loadDraft, outlineReceipts } from './delivery-draft-store.js';
import { resolveExportDestination, writeAtomically } from './manuscript-export.js';
import { transact } from './manuscript/bounded-kernel.js';
import { requireStore, sha256 } from './store-records.js';

/** One kind of author outline. `preview` and `register` run again inside the approval transaction. */
export interface OutlineForm<P extends AuthorOutlinePreview> {
  preview(): P;
  /** The exact checked bytes of the previewed outline. */
  write(preview: P): Uint8Array;
  /** What else this form records with the approval, or not at all. */
  register?(exportId: string): void;
}

/**
 * The one writer of author outline files and their records (ADR 0039; Issue #1905): the approved preview is checked again, the
 * exact bytes and destination are approved in one transaction, and one atomic write gets one receipt. It never records delivery.
 */
export async function exportOutline<P extends AuthorOutlinePreview>(db: DatabaseSync, dataRoot: string,
  { ref: { key }, digest }: ChooseAuthorOutlineInput, destination: string, form: OutlineForm<P>): Promise<OutlineReceipt> {
  const verify = () => {
    const preview = form.preview();
    requireStore(preview.digest === digest, 'DELIVERY_PREVIEW_STALE', '预览已变，请重新预览后另存。');
    return preview;
  };
  const bytes = form.write(verify());
  const payload = sha256(bytes);
  const target = await resolveExportDestination(destination, '.docx', dataRoot);
  const exportId = randomUUID();
  transact(db, () => {
    verify();
    requireStore(!outlineReceipts(db, key).some(r => r.outcome === 'ambiguous'),
      'DELIVERY_EXPORT_UNCERTAIN', '上次结果待确认，请先核对导出记录。');
    const saved = loadDraft(db, key);
    requireStore(saved, 'DELIVERY_EMPTY', '请先保存提纲。');
    db.prepare(`INSERT INTO author_outline_exports
      (export_id,draft_id,approval_id,actor,format,review_digest,destination,file_name,disposition,
       replaces_sha256,payload_sha256,payload_bytes,approved_at)
      VALUES (?,?,?,'本机编辑','docx',?,?,?,?,?,?,?,?)`).run(exportId, saved.id, randomUUID(), digest, target.path,
      target.fileName, target.disposition, target.replaces?.sha256 ?? null, payload, bytes.length, new Date().toISOString());
    form.register?.(exportId);
  });
  const result = await writeAtomically(target.path, bytes, payload, target.disposition, exportId, target.replaces);
  db.prepare(`INSERT INTO author_outline_receipts(export_id,outcome,failure_code,recorded_at)
    VALUES (?,?,?,?)`).run(exportId, result.outcome, 'code' in result ? result.code : null, new Date().toISOString());
  return outlineReceipts(db, key).find(r => r.exportId === exportId)!;
}
