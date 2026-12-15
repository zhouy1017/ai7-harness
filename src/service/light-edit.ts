import { randomUUID } from 'node:crypto';
import type { MechanicalRecheck, MechanicalScan } from '../shared/protocol/editorial-content.js';
import type { LightEditChange, LightEditChoice, LightEditConfirmation, LightEditPreview, LightEditRange, LightEditRow,
  LightEditScope } from '../shared/protocol/light-edit.js';
import { MAX_EXACT_REPLACEMENT_TARGETS } from './bounded-manuscript.js';
import { EditorialContentService } from './editorial-content/service.js';
import { lightEditSource, reviewLightEdits, type LightEditReaders } from './light-edit-review.js';
import { asNumber, asString, BoundedStoreError, requireBounded, transact } from './manuscript/bounded-kernel.js';
import { editorStepSummary, withEditorStep } from './manuscript/editor-steps.js';
import type { ReplacementRevisionStores } from './replacement-revisions.js';

interface Preview {
  readonly previewId: string;
  readonly digest: string;
  readonly grants: string;
  readonly preferences: string;
  readonly scan: MechanicalScan;
  readonly eligible: ReadonlyMap<string, string>;
  readonly choice?: { readonly confirmationId: string; readonly ids: ReadonlySet<string> };
}

export class LightEditRecheckError extends BoundedStoreError {
  constructor(readonly changes: MechanicalRecheck['changes']) {
    super('LIGHT_EDIT_STALE', `${[...new Set(changes.map(change => change.message))].join('')}请重新预览整批修改。`);
  }
}

/**
 * One instance per open proofreading view on EditorialStore's authority connection. A preview or confirmation is
 * disposable. Only Apply owns a receipt and only the manuscript's existing editor step owns undo and redo.
 */
export class LightEditService {
  readonly #scope: LightEditScope;
  readonly #content: EditorialContentService;
  #generation = 0;
  #preview: Preview | null = null;

  constructor(private readonly stores: ReplacementRevisionStores, scope: LightEditScope, private readonly readers: LightEditReaders) {
    const { bookId, manuscriptId, branchId, revisionId, reviewRunId } = scope;
    this.#scope = { bookId, manuscriptId, branchId, revisionId, reviewRunId };
    this.#content = new EditorialContentService(stores.db);
  }

  async preview(): Promise<LightEditPreview> {
    this.#preview = null;
    const generation = ++this.#generation;
    const { db } = this.stores;
    const { bookId, branchId } = this.#scope;
    const before = lightEditSource(this.stores, this.#scope, this.readers);
    // K02 yields between paragraphs. Never leave a write transaction open while it scans.
    const scan = await this.#content.scanMechanical(before.ledger.pin, branchId, before.context);
    return transact(db, () => {
      const source = lightEditSource(this.stores, this.#scope, this.readers);
      requireBounded(generation === this.#generation && source.digest === before.digest,
        'LIGHT_EDIT_STALE', '审阅或本书设置已变，请重新预览。');
      const moved = this.#content.checkPin(source.ledger.pin, bookId).changes.find(c => c.groupId === 'K01' || c.groupId === 'K02');
      requireBounded(!moved, 'LIGHT_EDIT_STALE', `${moved?.message}请重新检查后再预览。`);
      requireBounded(!scan.unapplied.length, 'LIGHT_EDIT_CONTEXT', '本书有无法核对的例外或保留位置，请先确认。');
      const { digest, grants, preferences, rows, revisionLabel, eligible } = reviewLightEdits(this.stores, source, this.readers, scan);
      const previewId = randomUUID();
      this.#preview = { previewId, digest, grants, preferences, scan, eligible };
      return { previewId, revisionLabel, rows, batchUnavailable: source.ledger.batchUnavailable ?? null,
        gaps: [...source.ledger.pin.gaps, ...scan.rules.flatMap(rule => rule.gaps)] };
    });
  }

  #requireScope(input: LightEditScope) {
    const scope = this.#scope;
    requireBounded(input.bookId === scope.bookId && input.manuscriptId === scope.manuscriptId && input.branchId === scope.branchId &&
      input.revisionId === scope.revisionId && input.reviewRunId === scope.reviewRunId,
      'LIGHT_EDIT_SOURCE', '这次选择或确认不属于本书、本稿次和这次审阅。');
  }

  prepare(choice: LightEditChoice, scope: LightEditScope = this.#scope): LightEditConfirmation {
    this.#requireScope(scope);
    const preview = this.#preview;
    this.#preview = null;
    requireBounded(preview && choice?.previewId === preview.previewId && Array.isArray(choice.selectedIds),
      'LIGHT_EDIT_PREVIEW', '请重新预览后再选择。');
    const ids = new Set<string>(choice.selectedIds);
    requireBounded(ids.size > 0 && ids.size <= MAX_EXACT_REPLACEMENT_TARGETS && ids.size === choice.selectedIds.length,
      'LIGHT_EDIT_SELECTION', `请选择 1 至 ${MAX_EXACT_REPLACEMENT_TARGETS} 处不同的修改。`);
    const { selected } = transact(this.stores.db, () => this.#check(preview, ids));
    const confirmationId = randomUUID();
    this.#preview = { ...preview, choice: { confirmationId, ids } };
    return { confirmationId, selected };
  }

  confirm(confirmationId: string, scope: LightEditScope = this.#scope): LightEditChange {
    this.#requireScope(scope);
    const preview = this.#preview;
    requireBounded(preview?.choice && confirmationId === preview.choice.confirmationId,
      'LIGHT_EDIT_CONFIRMATION', '这次确认已失效，请查看应用凭据或重新预览。');
    this.#preview = null;
    const { ids } = preview.choice;
    return transact(this.stores.db, () => {
      const { selected, reviewed } = this.#check(preview, ids);
      return commitBatch(this.stores, this.#scope, reviewed.ledgerRevisionId, confirmationId, selected);
    });
  }

  #check(preview: Preview, ids: ReadonlySet<string>) {
    const source = lightEditSource(this.stores, this.#scope, this.readers);
    const { pin, bookId, branchId } = source.ledger;
    requireBounded(!source.ledger.batchUnavailable, 'LIGHT_EDIT_CONTEXT', source.ledger.batchUnavailable ?? '无法核对本书的保护范围。');
    requireBounded(pin.digest === preview.scan.pinDigest, 'LIGHT_EDIT_STALE', '任务记录的内置内容版本已变，请重新预览。');
    const reviewed = reviewLightEdits(this.stores, source, this.readers, preview.scan);
    const rows = reviewed.rows.filter(row => ids.has(row.id));
    const refused = rows.find(row => row.exclusion !== null);
    const chosen = [...preview.eligible].filter(([id]) => ids.has(id));
    requireBounded(chosen.length === ids.size, 'LIGHT_EDIT_SELECTION', refused?.exclusion ?? '所选项不在本次预览中。');
    const checked = this.#content.recheckMechanical(pin, bookId, branchId, source.context, chosen.map(([, itemId]) => itemId));
    if (checked.state !== 'confirmed') throw new LightEditRecheckError(checked.changes);
    requireBounded(reviewed.digest === preview.digest, 'LIGHT_EDIT_STALE',
      `${refused?.exclusion ?? '稿次、规则或审阅决定已变。'}请重新预览整批修改。`);
    requireBounded(reviewed.grants === preview.grants, 'LIGHT_EDIT_AUTHORITY', '应用授权已变，请重新预览整批修改。');
    requireBounded(reviewed.preferences === preview.preferences, 'LIGHT_EDIT_PREFERENCES', '本书例外或偏好已变，请重新预览整批修改。');
    requireBounded(rows.length === ids.size && !refused && checked.edits.length === ids.size,
      'LIGHT_EDIT_SELECTION', refused?.exclusion ?? '所选项不在本次预览中。');
    const edits = new Map(checked.edits.map(edit => [edit.itemId, edit]));
    const selected = rows.map(row => {
      const edit = edits.get(preview.eligible.get(row.id)!);
      requireBounded(edit && edit.ruleId === 'PUNC-01' && edit.ruleVersion === 1 && edit.anchor.blockId === row.blockId &&
        edit.anchor.fromGrapheme === row.fromGrapheme && edit.anchor.toGrapheme === row.toGrapheme &&
        edit.anchor.quote === row.original && edit.proposed === row.proposed, 'LIGHT_EDIT_STALE', '规则命中已变，请重新预览整批修改。');
      const { blockId, fromGrapheme, toGrapheme, quote } = edit.anchor;
      return { ...row, blockId, fromGrapheme, toGrapheme, original: quote, proposed: edit.proposed };
    });
    return { selected, reviewed };
  }
}

function commitBatch(stores: ReplacementRevisionStores, scope: LightEditScope, ledgerRevisionId: string,
  confirmationId: string, selected: LightEditRow[]): LightEditChange {
  const { db, marks, apply, manuscript } = stores;
  const { manuscriptId, branchId } = scope;
  const blocks = [...new Set(selected.map(row => row.blockId))];
  const affected = db.prepare(`SELECT mark_id FROM editorial_marks WHERE branch_id = ? AND status IN ('open', 'resolved', 'applied')
    AND block_id IN (SELECT value FROM json_each(?)) AND anchor_state IN ('exact', 'drifted')`)
    .all(branchId, JSON.stringify(blocks)).map(row => asString(row.mark_id));
  const firstBlockId = blocks[0]!;
  return withEditorStep(db, branchId, {
    kind: 'accept-batch', label: count => `终校核红 · 修正重复顿号 ${count} 处`,
    preserveBatchAnchors: { firstBlockId, markIds: affected },
  }, () => {
    const atomicGroupId = selected.length > 1 ? randomUUID() : null;
    const markIds = selected.map(({ blockId, fromGrapheme, toGrapheme, original, proposed, basis }) => marks.createProduced({
      manuscriptId, branchId, blockId, fromGrapheme, toGrapheme, pinnedText: original!, proposedText: proposed,
      kind: 'change-suggestion', rationale: basis, body: '', atomicGroupId, atomicReason: '同一次终校核红确认，整批应用和撤销。',
      source: { kind: 'ai7', origin: 'review-category', label: '终校核红 · 重复顿号', taskId: null },
      basis: [{ blockId, fromGrapheme, toGrapheme, quote: original, label: basis }],
    }));
    const { application } = apply.applyBatch({ manuscriptId, branchId, windowStartBlockId: firstBlockId, markIds, clientEffectId: confirmationId });
    const work = manuscript.createManuscriptCheckpointWork(manuscriptId, branchId, 'Document Version / 文档版本');
    requireBounded(work.workId, 'LIGHT_EDIT_CHECKPOINT', '未能保存新的稿次。');
    try {
      while (!manuscript.advanceManuscriptCheckpointWork(work.workId).done) { /* bounded pages in this same transaction */ }
      const saved = manuscript.finalizeManuscriptCheckpointWork(work.workId, () => undefined);
      const step = editorStepSummary(db, branchId, 'undo');
      requireBounded(step?.kind === 'accept-batch' && application.after.workingDigest === saved.revisionDigest &&
        application.after.journalSequence === saved.journalSequence && saved.revisionId !== scope.revisionId,
        'LIGHT_EDIT_CHECKPOINT', '无法核对本次修改和保存的稿次。');
      const ranges = lightEditSelection(stores, scope, step.stepId);
      requireBounded(ranges.length === selected.length && ranges.every((item, index) => item.markId === markIds[index]),
        'LIGHT_EDIT_CHECKPOINT', '无法核对本次修改的范围。');
      return { ...scope, ledgerRevisionId, stepId: step.stepId, effectId: application.effectId,
        newRevisionId: saved.revisionId, workingDigest: saved.revisionDigest, journalSequence: saved.journalSequence,
        changes: ranges.map((item, index) => ({ ...item, id: selected[index]!.id })) };
    } catch (error) {
      manuscript.cancelManuscriptCheckpointWork(work.workId);
      throw error;
    }
  });
}

/** Re-open the exact selected ranges, including after restart and undo, from the original Effect, never by text search. */
export function lightEditSelection({ db }: ReplacementRevisionStores, scope: Pick<LightEditScope, 'bookId' | 'manuscriptId' | 'branchId' | 'revisionId'>,
  stepId: string): Array<LightEditRange & { markId: string; resultingFromGrapheme: number; resultingToGrapheme: number }> {
  return db.prepare(`SELECT p.mark_id, t.block_id, t.from_grapheme, t.to_grapheme, t.resulting_from_grapheme, t.resulting_to_grapheme
    FROM editor_step_effects e JOIN manuscript_effect_intents i ON i.effect_id = e.effect_id
    JOIN manuscript_effect_targets t ON t.effect_id = i.effect_id JOIN proposal_change_items p ON p.item_id = t.item_id
    WHERE e.step_id = ? AND e.generation = 1 AND i.book_id = ? AND i.manuscript_id = ? AND i.branch_id = ?
      AND i.base_revision_id = ? AND i.kind = 'apply' ORDER BY t.ordinal`)
    .all(stepId, scope.bookId, scope.manuscriptId, scope.branchId, scope.revisionId).map(row => ({
      markId: asString(row.mark_id), blockId: asString(row.block_id),
      fromGrapheme: asNumber(row.from_grapheme), toGrapheme: asNumber(row.to_grapheme),
      resultingFromGrapheme: asNumber(row.resulting_from_grapheme), resultingToGrapheme: asNumber(row.resulting_to_grapheme),
    }));
}
