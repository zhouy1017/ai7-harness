import type { DatabaseSync } from 'node:sqlite';
import type { CoverageManifestProjection } from '../../shared/protocol.js';
import type { ContinuationCheck } from '../../shared/protocol/returned-continuation.js';
import { reviewCategoryIdOfKind } from '../../shared/protocol/task-kinds.js';
import type { AnalysisPlanRecord } from '../analysis/baseline-analysis-types.js';
import { canonicalJson, requireAnalysis, sha256Hex } from '../analysis/canonical.js';
import type { AnalysisKindDefinition } from '../analysis/kind-definition.js';
import type { ContinuationScope } from '../analysis/reuse-plan.js';
import { noteProviderPlan } from '../review/start-receipt.js';

export interface PriorCheck {
  readonly label: string;
  readonly source: string | null;
  readonly reason: string | null;
  readonly affected: readonly number[];
  readonly provider: string | null;
  readonly prompt: string | null;
  readonly schema: string | null;
}

export interface ContinuationPlan {
  readonly bookId: string;
  readonly revisionId: string;
  readonly proof: string;
  readonly chain: string;
  readonly prior: ReadonlyMap<string, PriorCheck>;
  readonly checks: Map<string, ContinuationCheck>;
}

// The same synchronous extent as the existing brief and start receipt. The driver only uses the sealed plan.
const planning = new WeakMap<DatabaseSync, ContinuationPlan>();

export function withContinuation<T>(db: DatabaseSync, plan: ContinuationPlan, work: () => T): T {
  planning.set(db, plan);
  try { return work(); } finally { planning.delete(db); }
}

export function providerIdentity({ runBudgetCeiling: _ceiling, ...provider }: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(provider));
}

export interface FrozenContinuation extends ContinuationScope {
  readonly proof: string;
  readonly chain: string;
  readonly prompt: string;
}

export function frozenContinuation(plan: AnalysisPlanRecord | null): FrozenContinuation | undefined {
  return (plan as { continuation?: FrozenContinuation } | null)?.continuation;
}

/** Called only as a plan is being written or previewed. A different or partial predecessor forces a full new check. */
export function continuationCheck(db: DatabaseSync, definition: AnalysisKindDefinition, manifest: CoverageManifestProjection,
  provider: Record<string, unknown>, predecessor: string | null) {
  const planningNow = planning.get(db);
  if (planningNow === undefined) return;
  const { bookId, revisionId, proof, prior, checks } = planningNow;
  requireAnalysis(manifest.manuscript.bookId === bookId && manifest.manuscript.revisionId === revisionId,
    'RETURNED_REVISION_CHANGED', '补检计划的稿次已变，请重新核对返稿。');
  const checkId = reviewCategoryIdOfKind(definition.kind) ?? definition.kind;
  const old = prior.get(checkId);
  // The dynamic stage can ask for any chapter. Its tools may read only recomputed units.
  const reason = definition.dynamicStage ? '跨章回读可能需要任何一章，无法预先限定原文范围。'
    : old === undefined ? '上轮没有同项检查。' : old.reason ??
    (old.source === null || old.source !== predecessor ? '上轮整稿结果已不是本项的上一版。'
      : old.prompt !== definition.promptContractDigest || old.schema !== definition.schemaDigest ? '检查或规则版本不同。'
      : old.provider !== providerIdentity(provider) ? '模型、连接或权限不同。' : null);
  const scope: FrozenContinuation = { proof, chain: planningNow.chain, prompt: definition.promptContractDigest,
    source: reason === null ? predecessor : null, affected: old?.affected ?? [] };
  return { scope, record(plan: AnalysisPlanRecord | null) {
    if (definition.structuredOnly) return;
    const recomputed = plan ? plan.units.filter(u => u.disposition === 'recomputed').map(u => u.unitOrdinal) : manifest.units.map(u => u.ordinal);
    const reused = plan?.units.flatMap(u => u.reusedFrom === null ? [] : [{ unitOrdinal: u.unitOrdinal, revisionId: u.reusedFrom.revisionId, sourceUnitOrdinal: u.reusedFrom.unitOrdinal }]) ?? [];
    const check = { checkId, label: old?.label ?? checkId, recomputed, reused,
      reason: reason !== null ? reason + '需整项重查。' : recomputed.length === 0 ? '沿用本次返稿已完成的全部单元。'
        : reused.length ? '复用上轮已完成的相容单元，补查改动、邻段及受影响的判断。' : '没有可复用的完整单元，需整项重查。' };
    checks.set(checkId, check);
    noteProviderPlan(db, 'returned/' + definition.kind, { proof, check, prompt: scope.prompt, schema: definition.schemaDigest, manifest: manifest.digest });
  } };
}
