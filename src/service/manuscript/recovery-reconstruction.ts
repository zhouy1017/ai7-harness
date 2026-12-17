import type { DatabaseSync } from 'node:sqlite';
import type { ManuscriptBlockProjection } from '../../shared/protocol.js';
import { asNumber, asString, DIGEST_PATTERN, HISTORY_BATCH, MIGRATION_BATCH, one, requireBounded, stagedBlockLength, UUID_PATTERN, type SqlRow } from './bounded-kernel.js';
import { blockDigest, recoveryCommandEvidenceDigest, recoveryWorkingDigest } from './command-history.js';
import { journalHasStructuralEdits, verifyStructuralReconstruction } from './structural-edits.js';
import { paragraphCount, rowsFrom } from './working-positions.js';

/** What proves an interrupted lifetime's work: the journal replayed from its checkpoint, and the recovery facts at open. */

export function verifyRecoveryJournalReconstruction(
  db: DatabaseSync,
  branchId: string,
  manuscriptId: string,
  checkpointRevisionId: string,
  checkpointSequence: number,
  interruptedLifetimeId: string,
  reconstructionBaseSequence: number,
  reconstructionBaseDigest: string,
  journalSequence: number,
): void {
  requireBounded(
    UUID_PATTERN.test(branchId) && UUID_PATTERN.test(manuscriptId) && UUID_PATTERN.test(checkpointRevisionId) &&
      UUID_PATTERN.test(interruptedLifetimeId) && DIGEST_PATTERN.test(reconstructionBaseDigest) &&
      Number.isSafeInteger(checkpointSequence) && Number.isSafeInteger(reconstructionBaseSequence) &&
      Number.isSafeInteger(journalSequence) && checkpointSequence >= 0 &&
      reconstructionBaseSequence >= checkpointSequence && journalSequence > reconstructionBaseSequence,
    'RECOVERY_CLASSIFICATION_UNCERTAIN',
    '修订日志重建边界无效。',
  );
  const revision = one(db.prepare(
    `SELECT manuscript_id, branch_id, revision_digest FROM manuscript_revisions
     WHERE revision_id = ?`,
  ).all(checkpointRevisionId) as SqlRow[], 'RECOVERY_CLASSIFICATION_UNCERTAIN', '恢复检查点修订版缺失。');
  requireBounded(
    asString(revision.manuscript_id) === manuscriptId && asString(revision.branch_id) === branchId &&
      (reconstructionBaseSequence > checkpointSequence || asString(revision.revision_digest) === reconstructionBaseDigest),
    'RECOVERY_CLASSIFICATION_UNCERTAIN',
    '恢复检查点修订版绑定不一致。',
  );

  let journalCursor = checkpointSequence;
  let chainDigest = reconstructionBaseDigest;
  while (journalCursor < journalSequence) {
    const entries = db.prepare(
      `SELECT sequence, base_revision_id, block_id, resulting_block_digest,
              resulting_working_digest, command_group_id, command_kind, service_lifetime_id
       FROM edit_journal_entries
       WHERE branch_id = ? AND sequence > ? AND sequence <= ?
       ORDER BY sequence LIMIT ?`,
    ).all(branchId, journalCursor, journalSequence, HISTORY_BATCH) as SqlRow[];
    requireBounded(entries.length > 0, 'RECOVERY_CLASSIFICATION_UNCERTAIN', '修订日志序列无法连续重建。');
    for (const entry of entries) {
      const sequence = asNumber(entry.sequence);
      const groupId = asString(entry.command_group_id);
      const action = asString(entry.command_kind) as 'edit' | 'replacement' | 'split' | 'merge' | 'undo' | 'redo';
      requireBounded(
        sequence === journalCursor + 1 && asString(entry.base_revision_id) === checkpointRevisionId &&
          UUID_PATTERN.test(groupId) && ['edit', 'replacement', 'split', 'merge', 'undo', 'redo'].includes(action),
        'RECOVERY_CLASSIFICATION_UNCERTAIN',
        '修订日志的顺序或命令绑定无法精确重建。',
      );
      const evidenceDigest = recoveryCommandEvidenceDigest(db, groupId);
      const group = one(db.prepare(
        `SELECT branch_id, before_working_digest, after_working_digest
         FROM manuscript_command_groups WHERE command_group_id = ?`,
      ).all(groupId) as SqlRow[], 'RECOVERY_CLASSIFICATION_UNCERTAIN', '修订日志命令组缺失。');
      const representative = one(db.prepare(
        `SELECT block_id, before_digest, after_digest FROM manuscript_command_edits
         WHERE command_group_id = ? ORDER BY position LIMIT 1`,
      ).all(groupId) as SqlRow[], 'RECOVERY_CLASSIFICATION_UNCERTAIN', '修订日志命令证据为空。');
      const representativeDigest = action === 'undo'
        ? asString(representative.before_digest)
        : asString(representative.after_digest);
      requireBounded(
        asString(group.branch_id) === branchId && asString(representative.block_id) === asString(entry.block_id) &&
          representativeDigest === asString(entry.resulting_block_digest),
        'RECOVERY_CLASSIFICATION_UNCERTAIN',
        '修订日志代表内容块证据不一致。',
      );
      if (sequence === reconstructionBaseSequence) {
        requireBounded(
          asString(entry.resulting_working_digest) === reconstructionBaseDigest,
          'RECOVERY_CLASSIFICATION_UNCERTAIN',
          '恢复重建起点摘要不一致。',
        );
      } else if (sequence > reconstructionBaseSequence) {
        requireBounded(
          entry.service_lifetime_id !== null && asString(entry.service_lifetime_id) === interruptedLifetimeId,
          'RECOVERY_CLASSIFICATION_UNCERTAIN',
          '恢复修订日志不属于精确中断生命周期。',
        );
        const recomputed = recoveryWorkingDigest(chainDigest, sequence, action, groupId, evidenceDigest);
        requireBounded(
          recomputed === asString(entry.resulting_working_digest) &&
            (action !== 'undo' && action !== 'redo'
              ? asString(group.before_working_digest) === chainDigest && asString(group.after_working_digest) === recomputed
              : true),
          'RECOVERY_CLASSIFICATION_UNCERTAIN',
          '修订日志的工作状态链无法从不可变命令证据独立重算。',
        );
        chainDigest = recomputed;
      }
      journalCursor = sequence;
    }
  }
  requireBounded(
    journalCursor === journalSequence && chainDigest === asString(one(db.prepare(
      'SELECT working_digest FROM branch_working_state WHERE branch_id = ?',
    ).all(branchId) as SqlRow[], 'RECOVERY_CLASSIFICATION_UNCERTAIN', '恢复工作状态缺失。').working_digest),
    'RECOVERY_CLASSIFICATION_UNCERTAIN',
    '修订日志链与最近持久工作状态不一致。',
  );

  // Since a split or merge the checkpoint's blocks no longer stand position for position: its owner replays them by identity.
  if (journalHasStructuralEdits(db, branchId, checkpointSequence, journalSequence)) {
    return verifyStructuralReconstruction(db, branchId, checkpointRevisionId, checkpointSequence, journalSequence);
  }
  const checkpointInventory = one(db.prepare(
    'SELECT count(*) total, coalesce(max(position), 0) maximum FROM manuscript_block_versions WHERE revision_id = ?',
  ).all(checkpointRevisionId) as SqlRow[], 'RECOVERY_CLASSIFICATION_UNCERTAIN', '恢复检查点清单缺失。');
  const workingInventory = one(db.prepare(
    'SELECT count(*) total FROM working_blocks WHERE branch_id = ?',
  ).all(branchId) as SqlRow[], 'RECOVERY_CLASSIFICATION_UNCERTAIN', '恢复工作状态清单缺失。');
  requireBounded(
    asNumber(checkpointInventory.total) > 0 &&
      asNumber(checkpointInventory.total) === asNumber(checkpointInventory.maximum) &&
      asNumber(checkpointInventory.total) === asNumber(workingInventory.total) &&
      asNumber(workingInventory.total) === paragraphCount(db, branchId),
    'RECOVERY_CLASSIFICATION_UNCERTAIN',
    '恢复检查点与工作状态的内容块清单不一致。',
  );
  let blockCursor = 0;
  while (true) {
    const blocks = db.prepare(
      `SELECT block_id, position, kind, level, text, digest, grapheme_length
       FROM manuscript_block_versions
       WHERE revision_id = ? AND position > ? ORDER BY position LIMIT ?`,
    ).all(checkpointRevisionId, blockCursor, MIGRATION_BATCH) as SqlRow[];
    if (blocks.length === 0) break;
    // The working blocks standing at the same paragraph numbers, read once per batch.
    const standing = new Map(rowsFrom(db, branchId, asNumber(blocks[0]!.position), blocks.length).map((row) => [row.position, row] as const));
    for (const block of blocks) {
      blockCursor = asNumber(block.position);
      const blockId = asString(block.block_id);
      const kind = asString(block.kind) as ManuscriptBlockProjection['kind'];
      const level = block.level === null ? null : asNumber(block.level);
      let content = asString(block.text);
      let digest = asString(block.digest);
      requireBounded(
        blockCursor > 0 && stagedBlockLength(content, 'RECOVERY_CLASSIFICATION_UNCERTAIN', '恢复检查点文字超出有界范围。') === asNumber(block.grapheme_length) &&
          blockDigest(kind, level, content) === digest,
        'RECOVERY_CLASSIFICATION_UNCERTAIN',
        '恢复检查点内容块无效。',
      );
      let editSequence = checkpointSequence;
      while (editSequence < journalSequence) {
        const edits = db.prepare(
          `SELECT e.sequence, e.command_kind, ce.before_text, ce.before_digest, ce.after_text, ce.after_digest
           FROM edit_journal_entries e
           JOIN manuscript_command_edits ce ON ce.command_group_id = e.command_group_id AND ce.block_id = ?
           WHERE e.branch_id = ? AND e.sequence > ? AND e.sequence <= ?
           ORDER BY e.sequence LIMIT ?`,
        ).all(blockId, branchId, editSequence, journalSequence, HISTORY_BATCH) as SqlRow[];
        if (edits.length === 0) break;
        for (const edit of edits) {
          editSequence = asNumber(edit.sequence);
          const action = asString(edit.command_kind);
          const expectedText = action === 'undo' ? asString(edit.after_text) : asString(edit.before_text);
          const expectedDigest = action === 'undo' ? asString(edit.after_digest) : asString(edit.before_digest);
          const targetText = action === 'undo' ? asString(edit.before_text) : asString(edit.after_text);
          const targetDigest = action === 'undo' ? asString(edit.before_digest) : asString(edit.after_digest);
          requireBounded(
            content === expectedText && digest === expectedDigest && blockDigest(kind, level, targetText) === targetDigest,
            'RECOVERY_CLASSIFICATION_UNCERTAIN',
            '修订日志内容块无法从检查点精确重放。',
          );
          content = targetText;
          digest = targetDigest;
        }
      }
      const current = standing.get(blockCursor);
      requireBounded(current !== undefined, 'RECOVERY_CLASSIFICATION_UNCERTAIN', '持久工作内容块缺失。');
      requireBounded(
        current.blockId === blockId && current.kind === kind && current.level === level &&
          current.text === content && current.digest === digest &&
          current.graphemeLength === stagedBlockLength(content, 'RECOVERY_CLASSIFICATION_UNCERTAIN', '恢复工作文字超出有界范围。'),
        'RECOVERY_CLASSIFICATION_UNCERTAIN',
        '修订日志重建结果与持久工作状态不一致。',
      );
    }
  }
}

export function validateRecoveryTruth(db: DatabaseSync): void {
  const invalidLifetime = db.prepare(
    `SELECT lifetime_id FROM service_lifetimes
     WHERE (outcome = 'running' AND ended_at IS NOT NULL)
        OR (outcome IN ('clean', 'interrupted') AND ended_at IS NULL)
     LIMIT 1`,
  ).get() as SqlRow | undefined;
  requireBounded(invalidLifetime === undefined, 'SCHEMA_MIGRATION_FAILED', '服务生命周期事实不完整。');
  const invalidWrite = db.prepare(
    `SELECT lw.lifetime_id FROM service_lifetime_branch_writes lw
     LEFT JOIN edit_journal_entries e ON e.branch_id = lw.branch_id
       AND e.service_lifetime_id = lw.lifetime_id AND e.sequence = lw.high_water_sequence
     WHERE e.journal_entry_id IS NULL OR e.resulting_working_digest != lw.high_water_digest
       OR lw.reconstruction_base_sequence < lw.checkpoint_sequence
       OR lw.high_water_sequence <= lw.reconstruction_base_sequence
       OR lw.entry_count != lw.high_water_sequence - lw.reconstruction_base_sequence
       OR (SELECT count(*) FROM edit_journal_entries counted
           WHERE counted.branch_id = lw.branch_id AND counted.service_lifetime_id = lw.lifetime_id
             AND counted.sequence > lw.reconstruction_base_sequence) != lw.entry_count
     LIMIT 1`,
  ).get() as SqlRow | undefined;
  requireBounded(invalidWrite === undefined, 'SCHEMA_MIGRATION_FAILED', '服务生命周期修订日志高水位事实不完整。');
  const orphanJournal = db.prepare(
    `SELECT e.journal_entry_id FROM edit_journal_entries e
     LEFT JOIN service_lifetimes sl ON sl.lifetime_id = e.service_lifetime_id
     LEFT JOIN service_lifetime_branch_writes lw ON lw.lifetime_id = e.service_lifetime_id
       AND lw.branch_id = e.branch_id
     WHERE e.service_lifetime_id IS NOT NULL
       AND (sl.lifetime_id IS NULL OR lw.lifetime_id IS NULL OR e.sequence > lw.high_water_sequence)
     LIMIT 1`,
  ).get() as SqlRow | undefined;
  requireBounded(orphanJournal === undefined, 'SCHEMA_MIGRATION_FAILED', '修订日志生命周期绑定不完整。');
  const invalidAttention = db.prepare(
    `SELECT ra.attention_id FROM recovery_attention ra
     JOIN branch_working_state bws ON bws.branch_id = ra.branch_id
     WHERE ra.status IN ('pending', 'deferred') AND (
       ra.manuscript_id != bws.manuscript_id OR ra.journal_sequence != bws.journal_sequence
       OR ra.journal_working_digest != bws.working_digest
     ) LIMIT 1`,
  ).get() as SqlRow | undefined;
  requireBounded(invalidAttention === undefined, 'SCHEMA_MIGRATION_FAILED', '恢复待确认状态与稿件工作状态不一致。');
}
