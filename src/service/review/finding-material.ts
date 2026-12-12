import type { DatabaseSync } from 'node:sqlite';
import type { LearningEventObservation, LearningOriginalReference } from '../../shared/protocol.js';
import { canonicalRecord } from '../analysis/canonical.js';
import { DecisionFeedbackLedger } from '../decision-feedback.js';
import { LearningEligibilityLedger } from '../learning-eligibility.js';
import { EditorialLearningLedger } from '../learning/ledger.js';
import { readLearningMaterialEvent, recordLearningMaterialEvent } from '../learning/material-events.js';
import type { FindingContext } from './finding-context.js';
import { findingHistory, readReviewFindingAdoption } from './finding-dialogue.js';

function reference(kind: LearningOriginalReference['kind'], id: string, value: unknown): LearningOriginalReference {
  return { kind, id, sha256: canonicalRecord(value).digest };
}

function decisionOf(db: DatabaseSync, card: FindingContext): LearningEventObservation['finalDecision'] {
  const ignored = db.prepare(`SELECT disposition_id,sha256 FROM review_finding_dispositions
    WHERE review_run_id=? AND finding_id=? ORDER BY ordinal DESC LIMIT 1`).get(card.finding.reviewRunId, card.finding.findingId);
  if (ignored) {
    const decision = { kind: 'review-disposition', id: String(ignored.disposition_id), sha256: String(ignored.sha256) } as const;
    return { kind: 'ignored', decision, reason: decision };
  }
  const row = db.prepare(`SELECT d.*,r.reason,r.reason_source FROM proposal_change_items i JOIN proposal_item_decisions d USING(item_id)
    LEFT JOIN proposal_decision_reasons r USING(decision_id) WHERE i.mark_id=? ORDER BY d.ordinal DESC LIMIT 1`).get(card.source.markId);
  if (!row || !(row.disposition === 'accepted' || row.disposition === 'accepted-with-edit' || row.disposition === 'rejected')) return null;
  const id = String(row.decision_id);
  const standing = new DecisionFeedbackLedger(db).standing(id, typeof row.reason === 'string'
    ? { reason: row.reason, source: row.reason_source as 'reason-field' | 'suggested' | 'free-text' } : null);
  const feedback = db.prepare('SELECT feedback_id FROM proposal_decision_feedback WHERE decision_id=? ORDER BY ordinal DESC LIMIT 1').get(id);
  return { kind: row.disposition, decision: reference('proposal-decision', id, row),
    reason: standing.reason === null ? null : reference('decision-feedback', String(feedback?.feedback_id ?? id), standing.reason) };
}

export function findingMaterial(db: DatabaseSync, card: FindingContext) {
  const identity = { kind: 'review-finding', ...card.finding } as const;
  const key = canonicalRecord(identity).digest;
  const prior = readLearningMaterialEvent(db, key)?.version;
  const rememberedTarget = prior?.explicitIntent?.kind === 'button' ? prior.explicitIntent.target : null;
  const controls = new EditorialLearningLedger(db).wordImportControlPins(card.bookId);
  const materials = prior?.materials ?? [{ materialKey: 'review-finding:' + card.finding.reviewRunId + '/' + card.finding.findingId,
    materialDigest: card.digest }];
  const eligibility = new LearningEligibilityLedger(db);
  const excluded = materials.some(material => {
    const last = eligibility.history(card.bookId, material.materialKey).at(-1);
    return last && (last.choice === 'excluded' || last.choice === 'deferred' || last.materialDigest !== material.materialDigest);
  });
  const rememberUnavailable = !controls.global.enabled ? '学习已关闭。' : controls.book.excluded ? '本书已排除学习。'
    : excluded || !card.frozen ? '这条反馈暂不能用于学习。' : null;
  return { rememberedTarget, rememberUnavailable, record(target = rememberedTarget) {
    if (rememberUnavailable || !card.frozen) return 'ineligible' as const;
    const { turns, revisions } = findingHistory(db, card.finding);
    const adoption = readReviewFindingAdoption(db, card.finding);
    const originals: LearningOriginalReference[] = [
      { kind: 'finding', id: card.finding.findingId, sha256: card.digest },
      { kind: 'review-plan', id: card.frozen.taskId, sha256: card.frozen.binding.planEnvelopeDigest },
      reference('manuscript-revision', card.manuscriptRevisionId, { blockId: card.source.blockId, fromGrapheme: card.source.fromGrapheme,
        toGrapheme: card.source.toGrapheme, revisionId: card.manuscriptRevisionId }),
    ];
    const byTurn = new Map(revisions.map(r => [r.turnId, r]));
    for (const turn of turns) {
      originals.push(reference('finding-turn', turn.turnId, turn));
      const revision = byTurn.get(turn.turnId);
      if (revision) originals.push(reference('finding-revision', revision.revisionId, revision));
    }
    if (adoption) originals.push(reference('apply-effect', adoption.effectId, adoption));
    return recordLearningMaterialEvent(db, { identity, bookId: card.bookId, businessTaskId: card.frozen.taskId,
      operationalScope: card.frozen.scope, editorialDimension: card.source.categoryId, recordedAt: new Date().toISOString(),
      materials, originals, finalDecision: decisionOf(db, card),
      explicitIntent: target ? { kind: 'button', target } : prior?.explicitIntent ?? null }).state;
  } };
}
