import type { DatabaseSync } from 'node:sqlite';
import type { LearningSupervisionDirective, TrustedOperationalScope } from '../../shared/protocol.js';
import type {
  LearningEventIdentity, LearningEventObservation, LearningOriginalReference, ManualCommandSource, WordTrackedEditLearningSource,
} from '../../shared/protocol/learning.js';
import { deriveSpanEdit, graphemesOf } from '../../shared/mark-anchor.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { DecisionFeedbackLedger } from '../decision-feedback.js';
import { learningMaterialDigest, manualEditCandidate, type LearningMaterialCandidate } from '../learning-eligibility.js';
import { readLearningMaterialEvent, recordLearningMaterialEvent, reevaluateLearningEvents, withdrawLearningDecision } from './material-events.js';

/**
 * The sources AI7 already records, as learning events (ADR 0109 §1): each producer calls in inside its own transaction and leaves
 * references to its immutable records here, never their words. The card dialogue, its versions and its button are recorded by the
 * review card's own service, through the same intake and under the same identity.
 */

/** What an edit, a Word import or a suggestion outside a review is about is for the synthesis to find, never guessed here. */
const UNCLASSIFIED = 'unclassified';

type Row = Record<string, unknown>;

/** A suggestion and every mark it was made from, nearest first: 转为修改建议 and a saved next version each give it a mark of its own. */
const LINEAGE = `WITH RECURSIVE line(mark_id, depth) AS (SELECT ?, 0 UNION ALL
  SELECT m.converted_from_mark_id, line.depth + 1 FROM line JOIN editorial_marks m ON m.mark_id = line.mark_id WHERE m.converted_from_mark_id IS NOT NULL)`;

// Follow the same lineage as Apply. S2 must count a shared finalDecision.decision.id only once,
// even though each linked card retains its own dialogue and button target.
export function sourcesOfMark(db: DatabaseSync, markId: string): { identity: LearningEventIdentity; finding: Row | null }[] {
  const findings = db.prepare(`${LINEAGE} SELECT f.review_run_id, f.finding_id, f.category_id, f.sha256 FROM line JOIN review_findings f ON f.mark_id = line.mark_id
    ORDER BY line.depth, f.rowid`).all(markId);
  if (findings.length) return findings.map(finding => ({ identity: findingIdentity(finding), finding }));
  const item = db.prepare(`${LINEAGE} SELECT i.item_id FROM line JOIN proposal_change_items i ON i.mark_id = line.mark_id ORDER BY line.depth DESC LIMIT 1`).get(markId)!;
  return [{ identity: { kind: 'proposal-decision', proposalItemId: String(item.item_id) }, finding: null }];
}

/**
 * What every writer of one finding's event says about it: the category task that made it, and the scope it was made under, where
 * its result names one — a development result never becomes ordinary material.
 */
function findingFacts(db: DatabaseSync, finding: Row, launch: TrustedOperationalScope) {
  const row = db.prepare(`SELECT json_extract(r.canonical_json, '$.policyPin.operationalScope') scope, run.task_intent_id FROM review_run_category_events e
    JOIN analysis_result_set_revisions r ON r.revision_id = e.result_set_revision_id LEFT JOIN analysis_run_records run ON run.run_record_id = e.run_record_id
    WHERE e.review_run_id = ? AND e.category_id = ? AND e.state = 'materialized' ORDER BY e.sequence DESC LIMIT 1`)
    .get(String(finding.review_run_id), String(finding.category_id));
  return { businessTaskId: String(row?.task_intent_id ?? finding.review_run_id), editorialDimension: String(finding.category_id),
    operationalScope: typeof row?.scope === 'string' ? row.scope as TrustedOperationalScope : launch };
}

/** The finding itself, beside whatever the editor then decided about it, in the form the review card's dialogue also writes. */
const findingMaterial = (finding: Row) => ({ materialKey: `review-finding:${String(finding.review_run_id)}/${String(finding.finding_id)}`, materialDigest: String(finding.sha256) });
const findingOriginal = (finding: Row): LearningOriginalReference => ({ kind: 'finding', id: String(finding.finding_id), sha256: String(finding.sha256) });

function findingIdentity(finding: Row): LearningEventIdentity {
  return { kind: 'review-finding', reviewRunId: String(finding.review_run_id), findingId: String(finding.finding_id) };
}

const digestOf = (facts: unknown): string => sha256Hex(canonicalJson(facts));

/**
 * One Proposal Decision with the reason that stands for it now. The decision row has no digest of its own, so its reference covers
 * the exact row with its first reason; the reason's covers the standing words.
 */
export function decisionReferences(db: DatabaseSync, decisionId: string): Pick<NonNullable<LearningEventObservation['finalDecision']>, 'decision' | 'reason'> | null {
  const row = db.prepare(`SELECT d.*, r.reason, r.reason_source FROM proposal_item_decisions d
    LEFT JOIN proposal_decision_reasons r USING (decision_id) WHERE d.decision_id = ?`).get(decisionId);
  if (row === undefined) return null;
  const { reason } = new DecisionFeedbackLedger(db).standing(decisionId, typeof row.reason === 'string'
    ? { reason: row.reason, source: row.reason_source as 'reason-field' | 'suggested' | 'free-text' } : null);
  const feedback = db.prepare('SELECT feedback_id FROM proposal_decision_feedback WHERE decision_id = ? ORDER BY ordinal DESC LIMIT 1').get(decisionId);
  return { decision: { kind: 'proposal-decision', id: decisionId, sha256: digestOf(row) },
    reason: reason === null ? null : { kind: 'decision-feedback', id: String(feedback?.feedback_id ?? decisionId), sha256: digestOf(reason) } };
}

/**
 * One Proposal Decision after its ledger row, its reason and any later reason stand. An acceptance, acceptance with edits or
 * rejection is the source's final decision, with the editor's reason when there is one; 撤回, 暂不决定, an Apply taken back and a
 * conflict AI7 itself resolved leave the source without one.
 */
export function recordDecisionMaterial(db: DatabaseSync, decisionId: string, launch: TrustedOperationalScope,
  material: LearningMaterialCandidate | null, readmitted?: ReturnType<typeof sourcesOfMark>[number]): void {
  const row = db.prepare(`SELECT d.item_id, d.disposition, d.decided_revision_id, d.recorded_at, i.mark_id, m.book_id, m.source_task_id, v.revision_digest
    FROM proposal_item_decisions d JOIN proposal_change_items i ON i.item_id = d.item_id JOIN editorial_marks m ON m.mark_id = i.mark_id
    JOIN manuscript_revisions v ON v.revision_id = d.decided_revision_id WHERE d.decision_id = ?`).get(decisionId) as Row | undefined;
  const refs = decisionReferences(db, decisionId);
  if (row === undefined || refs === null) return;
  const recordedAt = material?.recordedAt ?? String(row.recorded_at);
  const kind = String(row.disposition);
  const sources = readmitted ? [readmitted] : sourcesOfMark(db, String(row.mark_id));
  for (const { identity, finding } of sources) {
    // The candidate already leaves out a conflict AI7 resolved by itself, until the editor gives it a reason.
    if (material === null || kind !== 'accepted' && kind !== 'accepted-with-edit' && kind !== 'rejected') {
      withdrawLearningDecision(db, identity, refs.decision, recordedAt);
      continue;
    }
    const decided = { materialKey: material.materialKey, materialDigest: learningMaterialDigest(material) };
    recordLearningMaterialEvent(db, { identity, bookId: String(row.book_id), recordedAt, finalDecision: { kind, ...refs }, explicitIntent: null,
      ...(finding === null
        ? { businessTaskId: String(row.source_task_id ?? row.item_id), editorialDimension: UNCLASSIFIED, operationalScope: launch, materials: [decided],
            originals: [{ kind: 'manuscript-revision', id: String(row.decided_revision_id), sha256: String(row.revision_digest) }] }
        : { ...findingFacts(db, finding, launch), materials: [findingMaterial(finding), decided], originals: [findingOriginal(finding)] }) });
  }
}

/** 忽略并说明: the finding's final decision, whose own record keeps the reason. */
export function recordIgnoredFindingMaterial(db: DatabaseSync, bookId: string, reviewRunId: string, findingId: string,
  launch: TrustedOperationalScope, material: LearningMaterialCandidate): void {
  const findings = db.prepare(`SELECT review_run_id, finding_id, category_id, sha256 FROM review_findings
    WHERE (review_run_id = ? AND finding_id = ?) OR mark_id = (SELECT mark_id FROM review_findings WHERE review_run_id = ? AND finding_id = ?)`)
    .all(reviewRunId, findingId, reviewRunId, findingId);
  const row = db.prepare(`SELECT disposition_id, recorded_at, sha256 FROM review_finding_dispositions
    WHERE review_run_id = ? AND finding_id = ? ORDER BY ordinal DESC LIMIT 1`).get(reviewRunId, findingId);
  if (row === undefined) return;
  const decision: LearningOriginalReference = { kind: 'review-disposition', id: String(row.disposition_id), sha256: String(row.sha256) };
  for (const finding of findings) recordLearningMaterialEvent(db, { identity: findingIdentity(finding), bookId, ...findingFacts(db, finding, launch), recordedAt: String(row.recorded_at),
    materials: [findingMaterial(finding), { materialKey: material.materialKey, materialDigest: learningMaterialDigest(material) }],
    originals: [findingOriginal(finding)], finalDecision: { kind: 'ignored', decision, reason: decision }, explicitIntent: null });
}

/**
 * The findings whose own words this command changed: the marks it left on changed text, through the lineage Apply follows. The
 * command stays its own source and is counted with such a finding (ADR 0115 §5).
 */
function findingsEdited(db: DatabaseSync, { branchId, commandGroupId }: ManualCommandSource): LearningOriginalReference[] {
  const touched = db.prepare(`SELECT c.before_text, c.after_text, m.mark_id, m.from_grapheme, m.to_grapheme FROM manuscript_command_edits c
    JOIN editorial_marks m ON m.branch_id = ? AND m.block_id = c.block_id AND m.anchor_state = 'drifted' WHERE c.command_group_id = ?`).all(branchId, commandGroupId);
  const findings = new Map<string, LearningOriginalReference>();
  for (const mark of touched) {
    const span = deriveSpanEdit(graphemesOf(String(mark.before_text)), graphemesOf(String(mark.after_text)));
    if (span === null || Number(mark.from_grapheme) > span.fromGrapheme + span.insertedGraphemes || Number(mark.to_grapheme) < span.fromGrapheme) continue;
    for (const finding of db.prepare(`${LINEAGE} SELECT f.finding_id, f.sha256 FROM line JOIN review_findings f ON f.mark_id = line.mark_id`).all(String(mark.mark_id))) {
      findings.set(String(finding.sha256), findingOriginal(finding));
    }
  }
  return [...findings.values()];
}

/** One manual command: an observation of what the editor did, never a decision or a vote. */
export function recordManualMaterial(db: DatabaseSync, source: ManualCommandSource, operationalScope: TrustedOperationalScope): void {
  const material = manualEditCandidate(source);
  recordLearningMaterialEvent(db, { identity: { kind: 'manual-edit-journal', commandGroupId: source.commandGroupId }, bookId: source.bookId,
    businessTaskId: source.commandGroupId, editorialDimension: UNCLASSIFIED, operationalScope, recordedAt: source.durableAt,
    materials: [{ materialKey: material.materialKey, materialDigest: learningMaterialDigest(material) }],
    originals: [{ kind: 'manual-command', id: source.commandGroupId, sha256: source.evidenceDigest }, ...findingsEdited(db, source)], finalDecision: null, explicitIntent: null });
}

/** One Word file with every admitted pair it brought. The file's own digest names it, so a later import of it is the same event. */
export function recordWordMaterial(db: DatabaseSync, sources: readonly WordTrackedEditLearningSource[], operationalScope: TrustedOperationalScope,
  recordedAt: string): void {
  const first = sources[0];
  if (first === undefined) return;
  recordLearningMaterialEvent(db, { identity: { kind: 'word-tracked-edit', sourceDigest: first.sourceDigest }, bookId: first.bookId,
    businessTaskId: first.importCommitId, editorialDimension: UNCLASSIFIED, operationalScope, recordedAt,
    materials: sources.map(({ materialKey, materialDigest }) => ({ materialKey, materialDigest })),
    originals: [{ kind: 'word-import', id: first.importCommitId, sha256: first.sourceDigest }], finalDecision: null, explicitIntent: null });
}

/**
 * A direction the editor gave the learning for one Book. The other directives already act as the editor's own rules or stops, and
 * a direction for the house or a category belongs to no Book: the pass reads both from the supervision ledger itself.
 */
export function recordSupervisionMaterial(db: DatabaseSync, directive: LearningSupervisionDirective): void {
  if (directive.operation !== 'supervise' || directive.effect !== 'guide' || directive.scope.kind !== 'book') return;
  recordLearningMaterialEvent(db, { identity: { kind: 'supervision-directive', directiveId: directive.directiveId }, bookId: directive.scope.bookId,
    businessTaskId: directive.directiveId, editorialDimension: directive.categoryId, operationalScope: directive.operationalScope,
    recordedAt: directive.recordedAt, materials: [],
    originals: [{ kind: 'supervision-directive', id: directive.directiveId, sha256: digestOf(directive) }],
    finalDecision: null, explicitIntent: { kind: 'supervision', directiveId: directive.directiveId } });
}

/**
 * The editor decided again whether these materials may be learned from. A decision whose reason changed meanwhile is read anew,
 * now that its current words are decided on; one that never entered intake stays outside it.
 */
export function reevaluateDecidedMaterials(db: DatabaseSync, bookId: string, materialKeys: readonly string[],
  decisionOf: (decisionId: string) => LearningMaterialCandidate | null): void {
  reevaluateLearningEvents(db, bookId, materialKeys);
  for (const materialKey of materialKeys) {
    const decisionId = /^proposal-decision:(.+)$/u.exec(materialKey)?.[1];
    if (decisionId === undefined) continue;
    const found = db.prepare(`SELECT i.mark_id, (SELECT l.decision_id FROM proposal_item_decisions l WHERE l.item_id = d.item_id
        ORDER BY l.ordinal DESC LIMIT 1) latest FROM proposal_item_decisions d JOIN proposal_change_items i ON i.item_id = d.item_id WHERE d.decision_id = ?`)
      .get(decisionId);
    if (found?.latest !== decisionId) continue;
    for (const source of sourcesOfMark(db, String(found.mark_id))) {
      const known = readLearningMaterialEvent(db, sha256Hex(canonicalJson(source.identity)));
      if (known && known.version.finalDecision === null) {
        recordDecisionMaterial(db, decisionId, known.event.operationalScope, decisionOf(decisionId), source);
      }
    }
  }
}
