import { platformToolsFromProjection } from '../provider/search-service.js';
import type { AdmittedProviderRule, LaunchPolicyProjection } from '../../shared/protocol.js';
import { reviewCategoryKindId } from '../../shared/protocol.js';
import { liveKindAdmission, liveKindRule, liveNonWebReviewAllowed, modelAdmitsPlatformTools } from '../analysis/live-kind-admission.js';
import { unsentKindReason } from '../launch-role-dispatch.js';
import { BUILTIN_REVIEW_CATEGORY_CONFIGURATION, type ReviewCategoryConfigurationEntry } from './category-configuration.js';

/** The verified policy projection supplied by the policy-selection owner (#831). */
export type ReviewProviderRule = AdmittedProviderRule;

export const LIVE_REVIEW_UNAVAILABLE = '当前处理策略尚未允许这一审阅类别实时执行。';

export function liveReviewUnavailableReason(entry: ReviewCategoryConfigurationEntry, policy?: LaunchPolicyProjection): string {
  const unsent = policy?.operationalScope === 'ordinary-production' ? unsentKindReason(reviewCategoryKindId(entry.categoryId)) : null;
  return unsent !== null ? unsent : policy?.operationalScope === 'ordinary-production' && policy.providerProcessing.bindingState === 'setup-required'
    ? '请先在设置 › 模型服务中配置模型凭据。'
    : LIVE_REVIEW_UNAVAILABLE;
}

/**
 * Reference-free, non-web model review (#809). Configuration describes the implemented executor;
 * the selected, verified policy alone admits its exact kind. Missing or ambiguous rules fail closed.
 * Model-free leads keep their existing path and never acquire a Provider rule here.
 */
export function liveReviewRule(
  policy: LaunchPolicyProjection,
  entry: ReviewCategoryConfigurationEntry,
): ReviewProviderRule | null {
  if (entry.seriesKnowledge !== undefined) {
    const rule = liveKindRule(policy, reviewCategoryKindId(entry.categoryId), ['public-or-synthetic', 'series-knowledge-excerpt']);
    return entry.categoryId === 'series-consistency' && entry.executor === 'review-category-contract' && rule?.seriesKnowledgeAllowed === true ? rule : null;
  }
  if (entry.categoryId === 'publication-risk') {
    const kind = reviewCategoryKindId(entry.categoryId);
    const rule = liveKindRule(policy, kind, ['public-or-synthetic']);
    return entry.executor === 'review-category-contract' && liveNonWebReviewAllowed(policy, kind) ? rule : null;
  }
  if (entry.searchEngine) {
    if (!['factual-review', 'academic-integrity'].includes(entry.categoryId)) return null;
    const rule = liveKindRule(policy, reviewCategoryKindId(entry.categoryId), ['public-or-synthetic']);
    return rule !== null && (entry.executor === 'review-category-contract' || entry.executor === 'factual-review-kind') && platformToolsFromProjection(rule) !== null &&
      modelAdmitsPlatformTools(rule.route, rule.model) ? rule : null;
  }
  if (entry.executor !== 'review-category-contract') return null;
  if (entry.categoryId === 'run-synthesis') return liveKindRule(policy, reviewCategoryKindId(entry.categoryId), ['public-or-synthetic']);
  if (entry.categoryId === 'cross-deliverable-consistency') {
    if (entry.deliverables?.unavailableReason !== null || entry.deliverables.participants.length === 0) return null;
    const rule = liveKindRule(policy, reviewCategoryKindId(entry.categoryId), ['public-or-synthetic', 'editorial-deliverable-excerpt']);
    return rule?.editorialDeliverablesAllowed === true ? rule : null;
  }
  const implemented = BUILTIN_REVIEW_CATEGORY_CONFIGURATION.categories.find((category) => category.categoryId === entry.categoryId);
  if (implemented?.executor !== 'review-category-contract' || implemented.searchEngine) return null;
  return liveKindRule(policy, reviewCategoryKindId(entry.categoryId), ['public-or-synthetic']);
}

/** The shared execution owner admits only the exact reference-free built-in contract and binding. */
export function liveReviewKindAdmitted(
  policy: LaunchPolicyProjection | undefined,
  definition: { readonly kind: string; readonly promptContractDigest: string; readonly materialReferences?: unknown },
  binding: { readonly route: string; readonly endpoint: string; readonly model: string; readonly credentialSlot: string },
): boolean {
  const entry = BUILTIN_REVIEW_CATEGORY_CONFIGURATION.categories.find((category) => reviewCategoryKindId(category.categoryId) === definition.kind);
  if (entry === undefined) return false;
  // The shared admission (#429) re-derives the contract from the built-in configuration: a material-reference or
  // house-guideline wrapper changes the digest, and the live rule admits neither, even for a direct caller that bypasses
  // the Review Run's material-refusal checks.
  return liveKindAdmission(policy, definition, binding)?.modelRole === 'Main Editorial Role';
}
