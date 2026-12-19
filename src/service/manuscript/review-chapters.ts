import type { DatabaseSync } from 'node:sqlite';
import type { OutlineProjection } from '../../shared/protocol/series.js';
import type { ChapterAdjustment, ChapterReview } from '../../shared/protocol/manuscript-structure.js';
import { isRecord, sha256Hex } from '../analysis/canonical.js';
import { validateAnyLocalPlan } from '../review/deterministic/plan.js';
import { blockDigest } from './command-history.js';
import { graphemeLength } from './paragraph-pieces.js';
import { headingCandidates } from './structure-candidates.js';
import { workingBlock } from './working-positions.js';

/** Reuse only the completed local member of an authorized review, including a composite review.
 * Its frozen input is the entire reading boundary. Do not fetch neighbouring text outside it.
 */
export function reviewChapters(db: DatabaseSync, outline: OutlineProjection): ChapterReview | undefined {
  const { manuscriptId, branchId, revisionId, workingDigest } = outline;
  const unmapped = { kind: 'unmapped' } as const;
  try {
    const row = db.prepare(`SELECT r.review_run_id, r.book_id, r.ordinal, r.journal_sequence, r.manuscript_revision_id, r.working_digest,
        w.journal_sequence current_sequence, s.plan_digest, a.canonical_json approval, a.sha256 approval_digest
      FROM review_runs r JOIN review_run_authorizations a USING (review_run_id)
      JOIN review_local_stage_artifacts s USING (review_run_id)
      JOIN branch_working_state w ON w.branch_id = r.branch_id AND w.manuscript_id = r.manuscript_id
      WHERE r.book_id = (SELECT book_id FROM manuscripts WHERE manuscript_id = ?)
        AND r.manuscript_id = ? AND r.branch_id = ? AND s.state = 'materialized'
      ORDER BY r.ordinal DESC LIMIT 1`).get(manuscriptId, manuscriptId, branchId);
    if (!row) return undefined;
    if (row.working_digest !== workingDigest || row.manuscript_revision_id !== revisionId ||
        row.current_sequence !== row.journal_sequence) return { kind: 'stale' };
    if (typeof row.approval !== 'string' || sha256Hex(row.approval) !== row.approval_digest) return unmapped;
    const authorization: unknown = JSON.parse(row.approval);
    if (!isRecord(authorization) || authorization.reviewRunId !== row.review_run_id || !Array.isArray(authorization.approvals) ||
        !authorization.approvals.some(item => isRecord(item) && item.categoryId === 'local-text-check' &&
          item.taskIntentId === null && item.planEnvelopeDigest === row.plan_digest)) return unmapped;
    const stored = db.prepare('SELECT canonical_json, sha256 FROM review_runs WHERE review_run_id = ?').get(row.review_run_id!);
    if (typeof stored?.canonical_json !== 'string' || sha256Hex(stored.canonical_json) !== stored.sha256) return unmapped;
    const snapshot: unknown = JSON.parse(stored.canonical_json);
    if (!isRecord(snapshot) || snapshot.reviewRunId !== row.review_run_id || snapshot.bookId !== row.book_id ||
        snapshot.ordinal !== row.ordinal) return unmapped;
    const plan = snapshot.localPlan;
    validateAnyLocalPlan(plan);
    const journalSequence = Number(row.journal_sequence);
    if (plan.digest !== row.plan_digest || plan.source.manuscriptId !== manuscriptId || plan.source.branchId !== branchId ||
        plan.source.revisionId !== revisionId || plan.source.journalSequence !== journalSequence ||
        plan.source.workingDigest !== workingDigest) return unmapped;

    const candidates = headingCandidates(plan.blocks.map(({ position, text }) => ({
      // As in the import preview, only short lines enter the recognizers.
      position, text: text.length > 256 ? '' : text, kind: 'paragraph', graphemeLength: text.length > 256 ? text.length : graphemeLength(text),
    })));
    const byPosition = new Map(plan.blocks.map(block => [block.position, block]));
    const changes: ChapterAdjustment[] = [];
    let truncated = false;
    for (const candidate of candidates) {
      const frozen = byPosition.get(candidate.position)!;
      const live = workingBlock(db, branchId, frozen.blockId);
      if (!live || live.position !== frozen.position || live.text !== frozen.text ||
          live.digest !== blockDigest(live.kind, live.level, frozen.text)) return unmapped;
      if (live.kind !== 'paragraph' && live.kind !== 'heading' || live.level === candidate.suggestedLevel) continue;
      if (changes.length === 200) { truncated = true; break; }
      changes.push({ position: live.position, blockId: live.blockId, digest: live.digest, excerpt: candidate.excerpt,
        fromLevel: live.level, toLevel: candidate.suggestedLevel });
    }
    return changes.length === 0 ? undefined : { kind: 'ready', manuscriptId, branchId, revisionId, workingDigest,
      journalSequence, ordinal: Number(row.ordinal), changes, truncated };
  } catch {
    // An unusable review must never prevent the original outline from opening.
    return unmapped;
  }
}
