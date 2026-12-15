import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ChooseAuthorOutlineInput, DeliveryChange, DeliveryDraft, DeliveryKey, DeliveryRef, DeliveryScope, DeliveryStatus, OutlineReceipt,
} from '../shared/protocol/delivery-drafts.js';
import { authorDocx, authorPreview } from './author-outline.js';
import { compareDraft, createDraft, editDraft, projectPoints } from './delivery-draft-edit.js';
import { appendDraft, loadDraft, outlineReceipts } from './delivery-draft-store.js';
import { deliveryCandidates, deliveryStatus, type DeliveryLedgerReader } from './delivery-source.js';
import { contentUnavailable, DeliveryTemplates } from './delivery-template.js';
import { EditorialContentError } from './editorial-content/service.js';
import { resolveExportDestination, writeAtomically, type ManuscriptExportStore } from './manuscript-export.js';
import { transact } from './manuscript/bounded-kernel.js';
import { requireStore, sha256 } from './store-records.js';

export { installDeliveryDraftSchema } from './delivery-draft-store.js';
export { deliveryLedgerReader } from './delivery-source.js';

/** Supplied by the authority owner, never by renderer input. Reads must reflect the current route and source permissions. */
export interface DeliveryEnvironment {
  dataRoot: string;
  readLedger: DeliveryLedgerReader;
  manuscriptExport: Pick<ManuscriptExportStore, 'requireAvailable'>;
  allowed(scope: DeliveryScope, action: 'read' | 'author' | 'editorial' | 'export' | 'delivery'): boolean;
}

function ready(status: DeliveryStatus) {
  requireStore(status.current, 'DELIVERY_MANUSCRIPT_STALE', '这是旧稿的意见，只可查看。请打开当前稿的审阅。');
  if (status.contentGaps) throw new EditorialContentError('EDITORIAL_CONTENT_UNAVAILABLE',
    status.contentGaps[0]?.message ?? '交付模板不可用。', status.contentGaps);
  requireStore(!status.gaps.length, 'DELIVERY_GAPS', '审阅尚有缺口，请先补查：' + status.gaps.join('、'));
}

export class DeliveryDrafts {
  private readonly templates: DeliveryTemplates;

  constructor(private readonly db: DatabaseSync, private readonly env: DeliveryEnvironment) {
    this.templates = new DeliveryTemplates(db);
  }

  private allow(scope: DeliveryScope, action: Parameters<DeliveryEnvironment['allowed']>[1]) {
    requireStore(this.env.allowed(scope, action) === true, 'DELIVERY_NOT_ALLOWED', '当前权限不足，请检查本书的权限后重试。');
  }

  private source(scope: DeliveryScope) {
    this.allow(scope, 'read');
    const { bookId, revisionId, runId } = scope;
    const ledger = this.env.readLedger({ bookId, revisionId, runId });
    requireStore(ledger, 'DELIVERY_LEDGER_MISSING', '请先打开这次全面审阅的底账。');
    const status = deliveryStatus(scope, ledger);
    const identity = this.db.prepare(`SELECT 1 FROM manuscript_revisions r JOIN manuscripts m USING(manuscript_id)
      WHERE m.book_id=? AND m.role='primary' AND r.revision_id=? AND r.manuscript_id=? AND r.branch_id=?`)
      .get(scope.bookId, scope.revisionId, ledger.key.manuscriptId, ledger.key.branchId);
    requireStore(identity, 'DELIVERY_SCOPE_MISMATCH', '审阅与本书稿件不符，请重新打开本书。');
    return { ledger, status, ...this.templates.open(scope, status) };
  }

  inspectDelivery(scope: DeliveryScope): DeliveryStatus {
    return this.source(scope).status;
  }

  private open(key: DeliveryKey, ref?: DeliveryRef) {
    requireStore((key.audience === 'author' || key.audience === 'editorial') &&
      (key.view === 'outline' || key.view === 'chapter' || key.view === 'proof'),
    'DELIVERY_VIEW_INVALID', '请选择交付用途与受众。');
    this.allow(key, key.audience);
    const { ledger, status, pin, templates } = this.source(key);
    const saved = loadDraft(this.db, key);
    if (!saved || ref) ready(status);
    const version = saved?.version ?? 0;
    const ledgerRevision = saved?.ledgerRevision ?? status.ledgerRevision;
    requireStore(ledgerRevision <= status.ledgerRevision, 'DELIVERY_LEDGER_STALE', '当前底账早于已保存的草稿，请核对底账版本。');
    requireStore(!ref || (version === ref.version && ledgerRevision === ref.ledgerRevision),
      'DELIVERY_CONFLICT', '草稿已在别处更改，未覆盖。请重新打开并核对。');
    const items = deliveryCandidates(key, ledger);
    const content = saved?.content ?? createDraft(items);
    return { saved, content, items, status, ledgerRevision, version, ledger, pin, templates };
  }

  readDeliveryDraft(key: DeliveryKey): DeliveryDraft {
    const { saved, content, items, status, ledgerRevision, version, ledger, pin, templates } = this.open(key);
    const stale = status.ledgerRevision !== ledgerRevision;
    const points = projectPoints(content, items);
    let template;
    if (pin && !stale && status.current && !status.gaps.length) {
      try {
        template = this.templates.check(key, ledger, pin, templates, points, items);
      } catch (error) {
        contentUnavailable(status, error);
      }
    }
    return {
      key, version, ledgerRevision, status, points, ...(template && { template }),
      comparison: stale ? compareDraft(content, items).comparison : [],
      canUndo: saved?.undoVersion != null && !stale, exports: outlineReceipts(this.db, key),
    };
  }

  changeDeliveryDraft({ ref, change }: { ref: DeliveryRef; change: DeliveryChange }): DeliveryDraft {
    const { key, version } = ref;
    return transact(this.db, () => {
      const { saved, content, items, status, ledgerRevision, pin } = this.open(key, ref);
      requireStore(pin, 'DELIVERY_PIN_MISSING', '请先核对这次审阅使用的交付模板。');
      const stale = ledgerRevision !== status.ledgerRevision;
      requireStore(change.kind === 'refresh' ? stale && change.ledgerRevision === status.ledgerRevision : !stale,
        'DELIVERY_LEDGER_STALE', '底账已变，请查看最新对照后刷新。');
      if (!saved) appendDraft(this.db, ref, null, content, pin);
      let next = content;
      let undo: number | null = version;
      if (change.kind === 'refresh') {
        requireStore(Array.isArray(change.choices), 'DELIVERY_CHOICE_REQUIRED', '请先逐段对照手改。');
        next = compareDraft(content, items, change.choices).next;
        undo = null;
      } else if (change.kind === 'undo') {
        const prior = saved?.undoVersion == null ? null : loadDraft(this.db, key, saved.undoVersion);
        requireStore(prior && prior.ledgerRevision === ledgerRevision, 'DELIVERY_NO_UNDO', '没有可撤销的整理操作。');
        next = prior.content;
        undo = prior.undoVersion;
      } else {
        editDraft(content, items, change);
      }
      appendDraft(this.db, { key, version: version + 1, ledgerRevision: status.ledgerRevision }, undo, next, pin);
      return this.readDeliveryDraft(key);
    });
  }

  previewAuthorOutline(ref: DeliveryRef) {
    this.env.manuscriptExport.requireAvailable(this.env.allowed(ref.key, 'export') === true);
    requireStore(ref.key.view === 'outline' && ref.key.audience === 'author',
      'DELIVERY_WRONG_AUDIENCE', '请先打开给作者的初审提纲。');
    const draft = this.readDeliveryDraft(ref.key);
    ready(draft.status);
    requireStore(ref.version === draft.version, 'DELIVERY_CONFLICT', '草稿已变，请重新打开。');
    requireStore(ref.ledgerRevision === draft.ledgerRevision && ref.ledgerRevision === draft.status.ledgerRevision,
      'DELIVERY_LEDGER_STALE', '底账已变，请刷新草稿后预览。');
    return authorPreview(draft, ref);
  }

  /** Only main's resolved native choice may call this service operation. Its path is not part of the renderer API. */
  async exportAuthorOutline(input: ChooseAuthorOutlineInput, destination: string): Promise<OutlineReceipt> {
    const { ref, digest } = input;
    const { key } = ref;
    const verify = () => {
      const preview = this.previewAuthorOutline(ref);
      requireStore(preview.digest === digest, 'DELIVERY_PREVIEW_STALE', '预览已变，请重新预览后另存。');
      return preview;
    };
    const bytes = authorDocx(verify().paragraphs);
    const payload = sha256(bytes);
    const target = await resolveExportDestination(destination, '.docx', this.env.dataRoot);
    const exportId = randomUUID();
    transact(this.db, () => {
      verify();
      requireStore(!outlineReceipts(this.db, key).some(r => r.outcome === 'ambiguous'),
        'DELIVERY_EXPORT_UNCERTAIN', '上次结果待确认，请先核对导出记录。');
      const saved = loadDraft(this.db, key);
      requireStore(saved, 'DELIVERY_EMPTY', '请先保存提纲。');
      this.db.prepare(`INSERT INTO author_outline_exports
        (export_id,draft_id,approval_id,actor,format,review_digest,destination,file_name,disposition,
         replaces_sha256,payload_sha256,payload_bytes,approved_at)
        VALUES (?,?,?,'本机编辑','docx',?,?,?,?,?,?,?,?)`).run(exportId, saved.id, randomUUID(), digest, target.path,
        target.fileName, target.disposition, target.replaces?.sha256 ?? null, payload, bytes.length, new Date().toISOString());
    });
    const result = await writeAtomically(target.path, bytes, payload, target.disposition, exportId, target.replaces);
    this.db.prepare(`INSERT INTO author_outline_receipts(export_id,outcome,failure_code,recorded_at)
      VALUES (?,?,?,?)`).run(exportId, result.outcome, 'code' in result ? result.code : null, new Date().toISOString());
    return outlineReceipts(this.db, key).find(r => r.exportId === exportId)!;
  }

  recordAuthorDelivery({ key, exportId }: { key: DeliveryKey; exportId: string }): OutlineReceipt {
    return transact(this.db, () => {
      this.allow(key, 'delivery');
      const receipt = this.readDeliveryDraft(key).exports.find(r => r.exportId === exportId);
      requireStore(receipt && (receipt.outcome === 'created' || receipt.outcome === 'replaced'),
        'DELIVERY_EXPORT_REQUIRED', '请先核对本书已成功导出的作者提纲。');
      if (receipt.deliveredAt) return receipt;
      const deliveredAt = new Date().toISOString();
      this.db.prepare(`INSERT INTO author_outline_deliveries(export_id,actor,delivered_at) VALUES (?,'本机编辑',?)`)
        .run(exportId, deliveredAt);
      return { ...receipt, deliveredAt };
    });
  }
}
