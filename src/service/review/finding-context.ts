import type { DatabaseSync } from 'node:sqlite';
import type { EditorialMarkBasisProjection, ReviewFindingIdentity, BaselineAnalysisExecutionBindingProjection } from '../../shared/protocol.js';
import type { ExecutionBindingRecord } from '../analysis/baseline-analysis-types.js';
import { sha256Hex } from '../analysis/canonical.js';
import { requireStore } from '../store-records.js';
import { workingBlock } from '../manuscript/working-positions.js';
import { graphemesOf } from '../../shared/mark-anchor.js';
import type { ConfiguredProviderBinding } from '../launch-policy.js';

export const unavailable = '原审阅使用的模型目前不可用，请检查模型服务设置。';
export function findingContext(db: DatabaseSync, { reviewRunId, findingId }: ReviewFindingIdentity) {
  const row = db.prepare(`SELECT f.canonical_json, f.sha256, r.book_id, r.branch_id, r.manuscript_id, r.manuscript_revision_id,
    m.pinned_text, m.pinned_block_digest, m.block_id, m.from_grapheme, m.to_grapheme, m.anchor_state, m.status,
    b.canonical_json binding, b.sha256 binding_digest, p.canonical_json provider, p.sha256 provider_digest,
    EXISTS(SELECT 1 FROM review_finding_dispositions d JOIN review_findings x USING(review_run_id,finding_id)
      WHERE x.mark_id = f.mark_id) ignored,
    (SELECT d.disposition FROM proposal_change_items i JOIN proposal_item_decisions d USING(item_id)
      WHERE i.mark_id = f.mark_id ORDER BY d.ordinal DESC LIMIT 1) decision
    FROM review_findings f JOIN review_runs r USING(review_run_id)
    LEFT JOIN editorial_marks m ON m.mark_id = f.mark_id AND m.branch_id = r.branch_id AND m.book_id = r.book_id
    LEFT JOIN review_run_category_events e ON e.review_run_id=f.review_run_id AND e.category_id=f.category_id
      AND e.result_set_revision_id=json_extract(f.canonical_json,'$.resultSetRevisionId') AND e.run_record_id IS NOT NULL
    LEFT JOIN analysis_execution_attempts a ON a.run_record_id=e.run_record_id
    LEFT JOIN analysis_execution_bindings b ON b.attempt_id=a.attempt_id
    LEFT JOIN analysis_plan_records p ON p.task_intent_id=json_extract(b.canonical_json,'$.taskIntentId')
      AND p.plan_version=json_extract(b.canonical_json,'$.planVersion') AND p.component='provider-resolution-plan'
    WHERE f.review_run_id=? AND f.finding_id=? ORDER BY e.sequence DESC LIMIT 1`).get(reviewRunId, findingId);
  requireStore(row && sha256Hex(String(row.canonical_json)) === row.sha256, 'REVIEW_FINDING_NOT_FOUND', '找不到这条审阅发现。');
  const source = JSON.parse(String(row.canonical_json)) as ReviewFindingIdentity & {
    categoryId: string; blockId: string; fromGrapheme: number; toGrapheme: number; quote: string; note: string;
    replacement: string | null; markId: string | null; basis: EditorialMarkBasisProjection[]; clauseId: string | null; stateLine: string | null;
  };
  requireStore(source.reviewRunId === reviewRunId && source.findingId === findingId, 'REVIEW_RECORD_INVALID', '审阅记录不匹配。');
  const branchId = String(row.branch_id);
  const block = workingBlock(db, branchId, source.blockId);
  const stale = !block || row.anchor_state !== 'exact' || row.block_id !== source.blockId ||
    block.digest !== row.pinned_block_digest || row.from_grapheme !== source.fromGrapheme || row.to_grapheme !== source.toGrapheme ||
    graphemesOf(block.text).slice(source.fromGrapheme, source.toGrapheme).join('') !== row.pinned_text;
  const pending = row.status === 'open' && !row.ignored && (row.decision === null || row.decision === 'withdrawn');
  const card = { finding: { reviewRunId, findingId }, source, branchId, pending, stale, passage: row.pinned_text as string | null,
    bookId: String(row.book_id), manuscriptId: String(row.manuscript_id), manuscriptRevisionId: String(row.manuscript_revision_id),
    digest: String(row.sha256) };
  if (!row.binding) return { ...card, frozen: null };
  const b = JSON.parse(String(row.binding)) as ExecutionBindingRecord;
  requireStore(sha256Hex(String(row.binding)) === row.binding_digest && b.bookId === card.bookId &&
    b.providerResolutionPlanDigest === row.provider_digest && sha256Hex(String(row.provider)) === row.provider_digest,
    'REVIEW_RECORD_INVALID', '无法核对原审阅记录。');
  const { attemptId, harnessSessionId, behaviorCompositionDigest, promptContractDigest, planEnvelopeDigest,
    runSourceScopeDigest, providerResolutionPlanDigest, coverageManifestDigest, route, model, boundAt } = b;
  const binding: BaselineAnalysisExecutionBindingProjection = { attemptId, harnessSessionId, behaviorCompositionDigest,
    promptContractDigest, planEnvelopeDigest, runSourceScopeDigest, providerResolutionPlanDigest, coverageManifestDigest,
    route, model, boundAt, bindingDigest: String(row.binding_digest), nativeCarrierSha256: b.nativeArtifact.nativeCarrierSha256,
    fixtureIdentity: b.adapterPin?.fixtureIdentity ?? null, fixtureSha256: b.adapterPin?.fixtureSha256 ?? null, sidecarRevision: 2,
    ...(b.compositionVersion ? { compositionVersion: b.compositionVersion } : {}) };
  const { executionRoute } = JSON.parse(String(row.provider));
  const connection: ConfiguredProviderBinding = { route, model, endpoint: executionRoute.endpoint,
    credentialSlot: b.credentialSlot.slot, credentialReference: b.credentialSlot.credentialReference,
    ...(typeof executionRoute.reasoningEffort === 'string' ? { reasoningEffort: executionRoute.reasoningEffort } : {}) };
  return { ...card, frozen: { binding, connection, scope: b.policyPin.operationalScope, taskId: b.taskIntentId, runRecordId: b.runRecordId } };
}
export type FindingContext = ReturnType<typeof findingContext>;
