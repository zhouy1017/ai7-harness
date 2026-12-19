import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { ProcedureDefinitionPin } from '../../shared/protocol/procedures.js';
import { BLOCK_ID_PATTERN, DIGEST_PATTERN, UUID_PATTERN, canonicalJson, hasExactKeys, isRecord } from '../analysis/canonical.js';
import { isLocalTablePlan, validateAnyLocalPlan, type AnyLocalCheckPlan } from './deterministic/plan.js';
import { validateLocalResultV3, validateLocalStageArtifactV2, type LocalStageArtifactV2, type AnyLocalCheckResult } from './deterministic/checker.js';
import { LOCAL_CHECK_CATEGORY } from './deterministic/rules.js';
import { requireReview, recordOf, text } from './review-errors.js';

type SqlRow = Record<string, SQLOutputValue>;
interface LocalRunReading { localPlan?: AnyLocalCheckPlan; manuscript: AnyLocalCheckPlan['source']; composite?: unknown }

export function localSource(source: AnyLocalCheckPlan['source']): AnyLocalCheckPlan['source'] {
  return { manuscriptId: source.manuscriptId, branchId: source.branchId, revisionId: source.revisionId, journalSequence: source.journalSequence, workingDigest: source.workingDigest };
}

export type LocalStageState = 'started' | 'completed' | 'materialized' | 'interrupted' | 'cancelled' | 'failed' | 'refused';
export interface LocalStageArtifact {
  schema: 'ai7.review.local-stage-artifact/1' | 'ai7.review.local-stage-artifact/2' | 'ai7.review.local-stage-artifact/3'; reviewRunId: string; categoryId: typeof LOCAL_CHECK_CATEGORY;
  sequence: number; attemptId: string; state: LocalStageState; planDigest: string;
  procedure: ProcedureDefinitionPin; source: AnyLocalCheckPlan['source']; previousDigest: string | null;
  recordedAt: string; result: AnyLocalCheckResult | null; detail: string;
}

/** Shared by store startup and database export/merge validation; never consults current prose or runs work. */
export function readLocalStageArtifacts(db: DatabaseSync, runId: string): Array<{ record: LocalStageArtifact; digest: string }> {
  const row = db.prepare('SELECT canonical_json, sha256 FROM review_runs WHERE review_run_id = ?').get(runId) as SqlRow | undefined;
  requireReview(row !== undefined, 'REVIEW_RECORD_INVALID', '本地检查所属审阅记录缺失。');
  const snapshot = recordOf(text(row.canonical_json), text(row.sha256)) as unknown as LocalRunReading;
  const plan = snapshot.localPlan;
  requireReview(plan !== undefined, 'REVIEW_RECORD_INVALID', '本地检查计划缺失。');
  validateAnyLocalPlan(plan);
  requireReview(canonicalJson(plan.source) === canonicalJson(localSource(snapshot.manuscript)), 'REVIEW_RECORD_INVALID', '本地检查来源与审阅记录不一致。');
  const artifacts: Array<{ record: LocalStageArtifact; digest: string }> = [];
  for (const row of db.prepare('SELECT * FROM review_local_stage_artifacts WHERE review_run_id = ? ORDER BY sequence').all(runId) as SqlRow[]) {
    if (artifacts.length === 0) {
      const authorizationRow = db.prepare('SELECT canonical_json, sha256 FROM review_run_authorizations WHERE review_run_id = ?').get(runId) as SqlRow | undefined;
      requireReview(authorizationRow !== undefined, 'REVIEW_RECORD_INVALID', '本地工序缺少授权。');
      const authorization = recordOf(text(authorizationRow.canonical_json), text(authorizationRow.sha256));
      // A composite's one approval names its other members' plans beside the local one (Issue #1173).
      const approvals: unknown[] = Array.isArray(authorization.approvals) ? authorization.approvals : [];
      const local = snapshot.composite === undefined ? approvals.length === 1 ? approvals[0] : undefined
        : approvals.find((approval) => isRecord(approval) && approval.categoryId === LOCAL_CHECK_CATEGORY);
      requireReview(isRecord(local) && local.categoryId === LOCAL_CHECK_CATEGORY && local.planEnvelopeDigest === plan.digest && local.taskIntentId === null,
      'REVIEW_RECORD_INVALID', '本地工序授权与冻结计划不一致。');
    }
    const record = recordOf(text(row.canonical_json), text(row.sha256)) as unknown as LocalStageArtifact;
    const previous = artifacts.at(-1);
    if (plan.schema === 'ai7.review.local-plan/2') {
      validateLocalStageArtifactV2(record, plan, previous as { record: LocalStageArtifactV2; digest: string } | undefined);
      requireReview(record.reviewRunId === runId && record.sequence === row.sequence && record.attemptId === row.attempt_id &&
        record.state === row.state && record.planDigest === row.plan_digest && record.recordedAt === row.recorded_at,
      'REVIEW_RECORD_INVALID', '本地工序记录的摘要链或计划绑定无效。');
      artifacts.push({ record, digest: text(row.sha256) });
      continue;
    }
    requireReview(hasExactKeys(record as unknown as Record<string, unknown>, ['schema', 'reviewRunId', 'categoryId', 'sequence', 'attemptId', 'state', 'planDigest', 'procedure', 'source', 'previousDigest', 'recordedAt', 'result', 'detail']) &&
      record.schema === (isLocalTablePlan(plan) ? 'ai7.review.local-stage-artifact/3' : 'ai7.review.local-stage-artifact/1') && record.reviewRunId === runId && record.categoryId === LOCAL_CHECK_CATEGORY &&
      record.sequence === artifacts.length + 1 && record.sequence === row.sequence && record.attemptId === row.attempt_id && UUID_PATTERN.test(record.attemptId) &&
      record.state === row.state && record.planDigest === row.plan_digest && record.planDigest === plan.digest && record.recordedAt === row.recorded_at &&
      record.previousDigest === (previous?.digest ?? null) && canonicalJson(record.procedure) === canonicalJson(plan.procedure) && canonicalJson(record.source) === canonicalJson(plan.source) &&
      typeof record.detail === 'string' && record.detail.length <= 2000,
    'REVIEW_RECORD_INVALID', '本地工序记录的摘要链或计划绑定无效。');
    const previousState = previous?.record.state;
    const follows = record.state === 'started' ? previous === undefined || previousState === 'interrupted'
      : record.state === 'materialized' ? previousState === 'completed'
        : record.state === 'completed' || record.state === 'interrupted' ? previousState === 'started'
          : previous === undefined || previousState === 'started' || previousState === 'interrupted' || previousState === 'completed';
    requireReview(follows && (record.state === 'started' || previous === undefined || record.attemptId === previous.record.attemptId),
      'REVIEW_RECORD_INVALID', '本地工序状态次序无效。');
    if (record.state === 'completed' || record.state === 'materialized') {
      const result = record.result;
      if (isLocalTablePlan(plan)) validateLocalResultV3(result, plan);
      else {
      requireReview(result !== null && isRecord(result) && hasExactKeys(result, ['schema', 'planDigest', 'paragraphs', 'candidates', 'excluded', 'counts']) &&
        result.schema === 'ai7.review.local-result/1' && result.planDigest === plan.digest && result.paragraphs === plan.blocks.length &&
        Array.isArray(result.candidates) && result.candidates.length <= 10000 && Array.isArray(result.excluded) && result.excluded.length <= 256 && isRecord(result.counts) && hasExactKeys(result.counts, plan.rules.map(rule => rule.id)),
      'REVIEW_RECORD_INVALID', '本地工序结果无效或超出界限。');
      const ids = new Set<string>();
      for (const candidate of result.candidates) {
        requireReview(isRecord(candidate) && hasExactKeys(candidate, ['id', 'ruleId', 'version', 'blockId', 'from', 'to', 'quote', 'observation', 'basis']) &&
          typeof candidate.id === 'string' && DIGEST_PATTERN.test(candidate.id) && !ids.has(candidate.id) && plan.rules.some(rule => rule.id === candidate.ruleId && rule.version === candidate.version) &&
          typeof candidate.blockId === 'string' && BLOCK_ID_PATTERN.test(candidate.blockId) && Number.isSafeInteger(candidate.from) && Number.isSafeInteger(candidate.to) && Number(candidate.from) >= 0 && Number(candidate.to) > Number(candidate.from) &&
          typeof candidate.quote === 'string' && candidate.quote.length <= 65536 && typeof candidate.observation === 'string' && candidate.observation.length <= 500 &&
          (candidate.basis === 'national-standard' || candidate.basis === 'editor-convention'), 'REVIEW_RECORD_INVALID', '本地发现记录无效。');
        ids.add(candidate.id);
      }
      for (const count of Object.values(result.counts)) requireReview(isRecord(count) && hasExactKeys(count, ['checked', 'exempt', 'skipped', 'error', 'findings', 'disabled', 'outOfApplicability', 'notRecognized', 'noFinding']) &&
        Object.values(count).every((value) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 100000000), 'REVIEW_RECORD_INVALID', '本地检查计数无效。');
      for (const exclusion of result.excluded) requireReview(isRecord(exclusion) && hasExactKeys(exclusion, ['candidateId', 'reason']) && typeof exclusion.candidateId === 'string' &&
        exclusion.candidateId.length <= 64 && typeof exclusion.reason === 'string' && exclusion.reason.length <= 100, 'REVIEW_RECORD_INVALID', '本地排除记录无效。');
      }
      if (record.state === 'materialized') requireReview(canonicalJson(result) === canonicalJson(previous!.record.result), 'REVIEW_RECORD_INVALID', '本地物化结果与完成记录不一致。');
    } else requireReview(record.result === null, 'REVIEW_RECORD_INVALID', '未完成的本地工序不能携带结果。');
    artifacts.push({ record, digest: text(row.sha256) });
  }
  return artifacts;
}
export function validateLocalStageArtifacts(db: DatabaseSync): void {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'review_local_stage_artifacts' AND type = 'table'").get() === undefined) return;
  for (const row of db.prepare("SELECT review_run_id FROM review_runs WHERE json_type(canonical_json, '$.localPlan') IS NOT NULL OR review_run_id IN (SELECT review_run_id FROM review_local_stage_artifacts)").all()) readLocalStageArtifacts(db, String(row.review_run_id));
}
