import type { DatabaseSync } from 'node:sqlite';
import type { LearningEventObservation, LearningOriginalReference } from '../../shared/protocol.js';
import { canonicalRecord } from '../analysis/canonical.js';
import { decisionReferences } from '../learning/material-sources.js';
import { LearningEligibilityLedger } from '../learning-eligibility.js';
import { EditorialLearningLedger } from '../learning/ledger.js';
import { readLearningMaterialEvent, recordLearningMaterialEvent } from '../learning/material-events.js';
import type { FindingContext } from './finding-context.js';
import { findingHistory, readReviewFindingAdoption } from './finding-dialogue.js';

function reference(kind: LearningOriginalReference['kind'], id: string, value: unknown): LearningOriginalReference {
  return { kind, id, sha256: canonicalRecord(value).digest };
}

// Restate only an admitted decision. Later card actions must never recover a reversed Apply,
// a decision made with collection off or a keep-current conflict from the raw proposal rows.
function decisionOf(db: DatabaseSync, learning: EditorialLearningLedger, prior: LearningEventObservation['finalDecision']) {
  if (!prior || prior.kind === 'ignored') return prior;
  const id = prior.decision.id;
  const refs = learning.decisionMaterial(id) && decisionReferences(db, id);
  return refs ? { kind: prior.kind, ...refs } : null;
}

export function findingMaterial(db: DatabaseSync, card: FindingContext) {
  const identity = { kind: 'review-finding', ...card.finding } as const;
  const key = canonicalRecord(identity).digest;
  const prior = readLearningMaterialEvent(db, key)?.version;
  const rememberedTarget = prior?.explicitIntent?.kind === 'button' ? prior.explicitIntent.target : null;
  const learning = new EditorialLearningLedger(db);
  const controls = learning.wordImportControlPins(card.bookId);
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
      materials, originals, finalDecision: decisionOf(db, learning, prior?.finalDecision ?? null),
      explicitIntent: target ? { kind: 'button', target } : prior?.explicitIntent ?? null }).state;
  } };
}
