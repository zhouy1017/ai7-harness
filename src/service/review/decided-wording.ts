import type { DatabaseSync } from 'node:sqlite';
import type { ReviewFindingIdentity } from '../../shared/protocol/finding-dialogue.js';
import type { ReviewFindingWritten } from '../../shared/protocol/review-runs.js';
import { schemaHas } from '../statement-cache.js';
import { replacementForCard } from './model-comparison-conditions.js';
import type { ModelComparisonRecord, ModelComparisonResult } from './model-comparison-store.js';

/**
 * The words the editor's decision took where they are not the suggestion's own (#1958 B1): what stands in the manuscript is what
 * every later reading must say, beside where it came from. Nothing here is kept; each reader asks the records again.
 */
const LINEAGE = `WITH RECURSIVE line(mark_id) AS (SELECT ? UNION SELECT m.converted_from_mark_id FROM line JOIN editorial_marks m USING(mark_id)
  WHERE m.converted_from_mark_id IS NOT NULL)`;

interface Decided { readonly markId: string; readonly words: string; readonly recordedAt: string }
const DECIDED = `SELECT i.mark_id, coalesce(d.edited_text, i.proposed_text) words, d.disposition, d.recorded_at
  FROM proposal_item_decisions d JOIN proposal_change_items i USING(item_id)`;
const decidedOf = (row: Record<string, unknown> | undefined): Decided | null => row === undefined || row.disposition !== 'accepted' && row.disposition !== 'accepted-with-edit' ? null
  : { markId: String(row.mark_id), words: String(row.words), recordedAt: String(row.recorded_at) };

/** Whether the finding's own adoption was a 修正 with exactly these words: that record says where they came from. */
const fromCorrection = (db: DatabaseSync, { markId, words }: Decided): boolean => schemaHas(db, 'review_finding_adoptions') && db.prepare(`${LINEAGE} SELECT 1
  FROM line JOIN review_findings f USING(mark_id) JOIN review_finding_adoptions a USING(review_run_id, finding_id)
  JOIN review_finding_revisions v USING(review_run_id, finding_id, revision_id) WHERE json_extract(v.canonical_json, '$.replacement') = ? LIMIT 1`).get(markId, words) !== undefined;

/**
 * The model whose 换模型试读 had proposed exactly these words for this passage before they were decided on, or `null`. Words the
 * finding proposed itself are its own, and words the editor changed are the editor's.
 */
function trialModel(db: DatabaseSync, decided: Decided): string | null {
  const { markId, words, recordedAt } = decided;
  if (!schemaHas(db, 'review_model_comparisons')) return null;
  const rows = db.prepare(`${LINEAGE} SELECT f.canonical_json finding, c.canonical_json record, r.canonical_json result
    FROM line JOIN review_findings f USING(mark_id) JOIN review_model_comparisons c USING(review_run_id, finding_id)
    JOIN review_model_comparison_results r USING(comparison_id) WHERE r.outcome = 'completed' AND r.recorded_at <= ? ORDER BY r.recorded_at DESC`).all(markId, recordedAt);
  for (const row of rows) {
    const card = JSON.parse(String(row.finding)) as Parameters<typeof replacementForCard>[0] & { readonly replacement: string | null };
    if (card.replacement === words) return null;
    if ((JSON.parse(String(row.result)) as ModelComparisonResult).items.some((item) => replacementForCard(card, item) === words)) {
      if (fromCorrection(db, decided)) return null;
      const { first, second } = JSON.parse(String(row.record)) as ModelComparisonRecord, { modelLabel, providerLabel } = second.recipient;
      return modelLabel === first.recipient.modelLabel ? `${modelLabel} · ${providerLabel}` : modelLabel;
    }
  }
  return null;
}

/** The trial one decision took its words from. Such a decision is no observation of the editor's practice (ADR 0115 §5). */
export function trialOfDecision(db: DatabaseSync, decisionId: string): string | null {
  const decided = decidedOf(db.prepare(`${DECIDED} WHERE d.decision_id = ?`).get(decisionId));
  return decided === null ? null : trialModel(db, decided);
}

const wordingOf = (db: DatabaseSync, decided: Decided | null, original: string | null): ReviewFindingWritten | null => {
  if (decided === null || decided.words === original) return null;
  const model = trialModel(db, decided);
  if (model !== null) return { text: decided.words, from: 'trial', model };
  return { text: decided.words, from: fromCorrection(db, decided) ? 'revision' : 'editor' };
};

/** The same of the decision one Apply wrote for the finding, which stays readable after that Apply was undone. */
export function appliedWording(db: DatabaseSync, effectId: string, finding: ReviewFindingIdentity, original: string | null): ReviewFindingWritten | null {
  const row = db.prepare(`WITH RECURSIVE line(mark_id) AS (SELECT mark_id FROM review_findings WHERE review_run_id = ? AND finding_id = ?
      UNION SELECT m.mark_id FROM line JOIN editorial_marks m ON m.converted_from_mark_id = line.mark_id)
    ${DECIDED} JOIN manuscript_effect_targets t ON t.decision_id = d.decision_id JOIN line ON line.mark_id = i.mark_id WHERE t.effect_id = ? LIMIT 1`)
    .get(finding.reviewRunId, finding.findingId, effectId);
  return wordingOf(db, decidedOf(row), original);
}

/** What the mark's standing decision wrote or will write instead of `original`; `null` while it took the suggestion as it was, or took nothing. */
export function decidedWording(db: DatabaseSync, markId: string, original: string | null): ReviewFindingWritten | null {
  return wordingOf(db, decidedOf(db.prepare(`${DECIDED} WHERE i.mark_id = ? ORDER BY d.ordinal DESC LIMIT 1`).get(markId)), original);
}
