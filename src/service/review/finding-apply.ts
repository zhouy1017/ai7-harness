import type { DatabaseSync } from 'node:sqlite';
import type { ReviewFindingRevision } from '../../shared/protocol.js';
import { requireStore } from '../store-records.js';
import { readReviewFindingAdoption, recordReviewFindingAdoption } from './finding-dialogue.js';
import { findingContext } from './finding-context.js';
import { trialOfDecision } from './decided-wording.js';
import { findingMaterial } from './finding-material.js';

/** Runs inside commitExactReplacements after receipt insertion. Any conflict rolls back the entire batch. */
export function commitFindingAdoption(db: DatabaseSync, target: { markId: string; insertText: string },
  effectId: string, recordedAt: string, revision?: ReviewFindingRevision) {
  const rows = db.prepare(`WITH RECURSIVE lineage(mark_id) AS (
      SELECT ? UNION SELECT m.converted_from_mark_id FROM editorial_marks m JOIN lineage l ON l.mark_id=m.mark_id
      WHERE m.converted_from_mark_id IS NOT NULL)
    SELECT review_run_id, finding_id FROM review_findings JOIN lineage USING(mark_id)`).all(target.markId);
  let matched = false;
  for (const row of rows) {
    const finding = { reviewRunId: String(row.review_run_id), findingId: String(row.finding_id) };
    const selected = revision?.reviewRunId === finding.reviewRunId && revision.findingId === finding.findingId;
    matched ||= selected;
    const revisionId = selected ? revision.revisionId : null;
    const existing = readReviewFindingAdoption(db, finding);
    if (existing) {
      requireStore(existing.revisionId === revisionId, 'REVIEW_FINDING_ALREADY_ADOPTED', '这条发现已经采纳了其他版本。');
      continue;
    }
    recordReviewFindingAdoption(db, { ...finding, revisionId, effectId, recordedAt });
    // A correction, in the dialogue or in the editor's own text, is complete once its version is adopted (ADR 0115 §5). A trial's words are neither.
    const edited = db.prepare(`SELECT d.decision_id FROM manuscript_effect_targets t JOIN proposal_change_items i USING(item_id) JOIN proposal_item_decisions d USING(decision_id)
      WHERE t.effect_id=? AND i.mark_id=? AND d.disposition='accepted-with-edit' LIMIT 1`).get(effectId, target.markId);
    if (db.prepare('SELECT 1 FROM review_finding_dialogue_turns WHERE review_run_id=? AND finding_id=? LIMIT 1').get(finding.reviewRunId, finding.findingId) ||
      edited && trialOfDecision(db, String(edited.decision_id)) === null) findingMaterial(db, findingContext(db, finding)).record();
  }
  requireStore(!revision || (matched && target.insertText === revision.replacement), 'REVIEW_REVISION_INVALID', '所选版本与修改建议不匹配。');
}
