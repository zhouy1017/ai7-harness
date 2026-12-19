import type { DatabaseSync } from 'node:sqlite';
import type { CommitAttempt } from './import-review-records.js';
import { requireStore, StoreError } from './store-records.js';

/** Draft work may change only before any committed or uncertain evidence exists. */
export function requireUncommittedImportDraft(host: {
  authority: DatabaseSync;
  requireNoAbandonmentCleanupIntent: (draftId: string) => void;
  loadCommitAttemptForDraft: (draftId: string) => CommitAttempt | null;
}, draftId: string): void {
  try { host.requireNoAbandonmentCleanupIntent(draftId); } catch (error) {
    if (error instanceof StoreError && error.code === 'ABANDON_CLEANUP_PENDING') {
      throw new StoreError('ABANDON_CLEANUP_PENDING', '这次导入正在取消，请在导入页重试取消。');
    }
    throw error;
  }
  const attempt = host.loadCommitAttemptForDraft(draftId);
  requireStore(attempt?.state !== 'uncertain', 'IMPORT_COMMIT_OUTCOME_UNCERTAIN',
    '上次导入是否完成还在确认，请重新打开 AI7 后查看导入结果。');
  requireStore(attempt?.state !== 'committed' && host.authority.prepare('SELECT 1 FROM import_commits WHERE draft_id = ?').get(draftId) === undefined,
    'DRAFT_STATE_CHANGED', '这次导入已经完成，请从稿件页导入新版本。');
}
