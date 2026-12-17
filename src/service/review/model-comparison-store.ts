import type { DatabaseSync } from 'node:sqlite';
import type { ModelComparisonCondition, ModelComparisonItem, ModelComparisonPassage, ModelComparisonRecipient, ModelComparisonVerdict } from '../../shared/protocol/model-comparison.js';
import type { ReviewFindingIdentity } from '../../shared/protocol/finding-dialogue.js';
import { canonicalJson } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import type { ConfiguredProviderBinding } from '../launch-policy.js';

/**
 * 换模型试读 (#1937) keeps its own two append-only relations: what one comparison froze, written immediately before its first
 * request leaves, and what that request came to. Nothing else of the store names them, so no finding, mark, ledger, coverage,
 * decision or learning reader can meet a trial. A comparison without a result was sent and never confirmed.
 */
export const MODEL_COMPARISON_SCHEMA_SQL = {
  review_model_comparisons: `CREATE TABLE review_model_comparisons (
    comparison_id TEXT PRIMARY KEY,
    review_run_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
    client_command_id TEXT NOT NULL UNIQUE,
    started_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    FOREIGN KEY(review_run_id, finding_id) REFERENCES review_findings(review_run_id, finding_id),
    UNIQUE(review_run_id, finding_id, ordinal)
  ) STRICT`,
  review_model_comparison_results: `CREATE TABLE review_model_comparison_results (
    comparison_id TEXT PRIMARY KEY REFERENCES review_model_comparisons(comparison_id),
    outcome TEXT NOT NULL CHECK(outcome IN ('completed', 'outcome-unknown', 'unreadable', 'failed')),
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL
  ) STRICT`,
} as const;

export const MODEL_COMPARISON_TRIGGER_SQL = appendOnly({
  review_model_comparisons: 'MODEL_COMPARISON_IMMUTABLE',
  review_model_comparison_results: 'MODEL_COMPARISON_RESULT_IMMUTABLE',
});

/** The launch snapshot of one comparison: both readings' conditions by value and by exact reference, and the one recipient. */
export interface ModelComparisonRecord extends ReviewFindingIdentity {
  readonly schema: 'ai7.model-comparison/1';
  readonly comparisonId: string;
  readonly clientCommandId: string;
  readonly startedAt: string;
  readonly receipt: string;
  readonly categoryId: string;
  readonly categoryLabel: string;
  readonly manuscript: { readonly manuscriptId: string; readonly branchId: string; readonly revisionId: string };
  /** The passages by identity and digest. Their words stay the manuscript's own. */
  readonly passages: readonly (Omit<ModelComparisonPassage, 'text'> & { readonly digest: string })[];
  readonly omittedPassages: number;
  readonly conditions: readonly ModelComparisonCondition[];
  readonly verdict: ModelComparisonVerdict;
  readonly first: { readonly recipient: ModelComparisonRecipient; readonly runRecordId: string; readonly taskIntentId: string; readonly planEnvelopeDigest: string;
    readonly bindingDigest: string; readonly promptContractDigest: string };
  readonly second: { readonly recipient: ModelComparisonRecipient; readonly binding: ConfiguredProviderBinding; readonly credentialUpdatedAt: string;
    readonly promptContractDigest: string; readonly messageDigest: string; readonly tools: readonly string[]; readonly usageCeiling: number | null };
}

export interface ModelComparisonResult {
  readonly outcome: 'completed' | 'outcome-unknown' | 'unreadable' | 'failed';
  readonly recordedAt: string;
  readonly code: string | null;
  readonly items: readonly Omit<ModelComparisonItem, 'touchesKept'>[];
  /** Entries whose quotation is not in the passages: counted, never shown as the manuscript's words. */
  readonly unplaced: number;
  readonly requests: number;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
}

export interface StoredModelComparison { readonly record: ModelComparisonRecord; readonly result: ModelComparisonResult | null }

const stored = (row: Record<string, unknown>): StoredModelComparison => ({ record: JSON.parse(String(row.record)) as ModelComparisonRecord,
  result: row.result === null ? null : JSON.parse(String(row.result)) as ModelComparisonResult });
const SELECT = `SELECT c.canonical_json record, r.canonical_json result FROM review_model_comparisons c
  LEFT JOIN review_model_comparison_results r USING(comparison_id)`;

export function latestModelComparison(db: DatabaseSync, finding: ReviewFindingIdentity): StoredModelComparison | null {
  const row = db.prepare(`${SELECT} WHERE c.review_run_id = ? AND c.finding_id = ? ORDER BY c.ordinal DESC LIMIT 1`).get(finding.reviewRunId, finding.findingId);
  return row === undefined ? null : stored(row);
}

export function modelComparisonOfCommand(db: DatabaseSync, clientCommandId: string): StoredModelComparison | null {
  const row = db.prepare(`${SELECT} WHERE c.client_command_id = ?`).get(clientCommandId);
  return row === undefined ? null : stored(row);
}

export function recordModelComparison(db: DatabaseSync, record: ModelComparisonRecord): void {
  db.prepare(`INSERT INTO review_model_comparisons SELECT ?, ?, ?, COALESCE(MAX(ordinal), 0) + 1, ?, ?, ? FROM review_model_comparisons
    WHERE review_run_id = ? AND finding_id = ?`).run(record.comparisonId, record.reviewRunId, record.findingId, record.clientCommandId, record.startedAt,
    canonicalJson(record), record.reviewRunId, record.findingId);
}

export function recordModelComparisonResult(db: DatabaseSync, comparisonId: string, result: ModelComparisonResult): void {
  db.prepare('INSERT INTO review_model_comparison_results VALUES (?, ?, ?, ?)').run(comparisonId, result.outcome, result.recordedAt, canonicalJson(result));
}
