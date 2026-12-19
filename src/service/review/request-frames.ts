import {
  MAX_REVIEW_FINDING_REASON_CHARACTERS, MAX_REVIEW_RUN_CATEGORIES, MAX_WRITING_MATERIALS,
  REVIEW_FINDING_ID_PATTERN, REVIEW_FINDING_SEVERITIES, REVIEW_FINDING_STATUSES, REVIEW_SCOPE_KINDS,
  isReviewCategoryId, type ReviewOperation, type ReviewOperationMap, type ReviewScopeKind,
} from '../../shared/protocol.js';
import { readBookBriefLaunchChoice } from '../../shared/protocol/book-brief.js';
import { EVIDENCE_ASSURANCE_LEVELS } from '../../shared/protocol/factual-verification.js';
import { validReviewModelTiers, validRuntimeExecutionConfig, validTaskRelaunchSource } from '../../shared/runtime-execution-config.js';
import { BLOCK_ID_PATTERN, DIGEST_PATTERN, UUID_PATTERN, hasExactKeys, isRecord } from '../analysis/canonical.js';
import { canonicalPlanEdits } from '../analysis/plan-edits.js';
import { validTaskSkillChoices } from '../skill-library/schemas.js';
import { validLocalOptions } from './deterministic/plan.js';

type Rule = (value: unknown) => boolean;
const optional = (check: Rule): Rule => value => value === undefined || check(value);
const nullable = (check: Rule): Rule => value => value === null || check(value);
const uuid: Rule = value => typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value);
const digest: Rule = value => typeof value === 'string' && value.length === 64 && DIGEST_PATTERN.test(value);
const block: Rule = value => typeof value === 'string' && value.length === 28 && BLOCK_ID_PATTERN.test(value);
const ordinal: Rule = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

export function procedureDefinitionPin(candidate: unknown): boolean {
  return isRecord(candidate) && hasExactKeys(candidate, ['procedureId', 'version', 'digest']) &&
    typeof candidate.procedureId === 'string' && candidate.procedureId.isWellFormed() && candidate.procedureId.length > 0 &&
    candidate.procedureId.length <= 160 && ordinal(candidate.version) && digest(candidate.digest);
}

/** Distinct category identities, between `minimum` and the most one Review Run request names. */
export function validReviewCategoryIds(values: readonly unknown[], minimum: number): boolean {
  return values.length >= minimum && values.length <= MAX_REVIEW_RUN_CATEGORIES &&
    values.every((value) => isReviewCategoryId(value)) && new Set(values).size === values.length;
}

/**
 * 选章 names its first and last chapter by each chapter's first block, and 当前选区 its first and last block (Issue #423,
 * S77b); every other scope names neither.
 */
function validReviewRunScope(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, ['kind', 'fromChapterBlockId', 'toChapterBlockId']) ||
      !REVIEW_SCOPE_KINDS.includes(value.kind as ReviewScopeKind)) return false;
  return value.kind === 'chapters' || value.kind === 'selection'
    ? block(value.fromChapterBlockId) &&
      block(value.toChapterBlockId)
    : value.fromChapterBlockId === null && value.toChapterBlockId === null;
}

/**
 * 忽略并说明's reason: not blank, and at most the reason's characters once trimmed. The raw text may
 * carry the whitespace the store trims, so its own ceiling leaves room for that and for characters
 * outside the Basic Multilingual Plane.
 */
function validReviewFindingReason(value: unknown): boolean {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > MAX_REVIEW_FINDING_REASON_CHARACTERS * 4) return false;
  const reason = value.trim();
  return reason.length > 0 && [...reason].length <= MAX_REVIEW_FINDING_REASON_CHARACTERS;
}

const choice = {
  rememberedChoice: optional(value => typeof value === 'boolean'),
  executionConfig: optional(validRuntimeExecutionConfig),
};
const execution = {
  ...choice,
  previewed: optional(digest),
  confirmedWithoutChapters: optional(digest),
  skills: validTaskSkillChoices,
  brief: optional(value => readBookBriefLaunchChoice(value) !== null),
  startWhen: optional(value => value === 'now' || value === 'idle' || value === 'when-online'),
  evidenceAssuranceLevel: optional(value => EVIDENCE_ASSURANCE_LEVELS.some(level => level === value)),
  planEdits: optional(value => isRecord(value) &&
    Object.keys(value).every(key => ['removedSteps', 'disallowedAdaptations', 'askFirstAdaptations', 'runBudgetCeiling'].includes(key)) &&
    canonicalPlanEdits({ removedSteps: value.removedSteps, disallowedAdaptations: value.disallowedAdaptations,
      askFirstAdaptations: value.askFirstAdaptations, runBudgetCeiling: value.runBudgetCeiling }) !== null),
};

/** Continuations carry the same execution choices inside their own closed frame. */
export function validReviewExecution(input: Record<string, unknown>): boolean {
  return Object.entries(execution).every(([key, rule]) => rule(input[key]));
}

const reviewRunIdentity = { bookId: uuid, reviewRunId: uuid };
const prepare = {
  bookId: uuid,
  categoryIds: (value: unknown) => Array.isArray(value) && validReviewCategoryIds(value, 1),
  scope: validReviewRunScope,
  capturedProcedure: optional(nullable(value => isRecord(value) && hasExactKeys(value, ['versionId', 'documentSha256']) &&
    uuid(value.versionId) && digest(value.documentSha256))),
  procedureDefinition: optional(nullable(procedureDefinitionPin)),
  decisionId: optional(uuid),
  seriesId: optional(nullable(uuid)),
  materialIds: optional(value => Array.isArray(value) && value.length <= MAX_WRITING_MATERIALS && value.every(uuid)),
  localCheck: optional(validLocalOptions),
};

// Every wire field, including an optional one, must have a rule. The same keys close the frame at runtime.
const frames: { [Op in ReviewOperation]: { [Key in keyof ReviewOperationMap[Op]['input']]-?: Rule } } = {
  inspectReviewWorkspace: {
    bookId: uuid, reviewRunId: nullable(uuid), executionConfig: choice.executionConfig,
    findingsAfterOrdinal: optional(nullable(ordinal)), excludedAfterOrdinal: optional(nullable(ordinal)),
    categoryId: optional(nullable(isReviewCategoryId)), chapterBlockId: optional(nullable(block)),
    severity: optional(nullable(value => REVIEW_FINDING_SEVERITIES.some(level => level === value))),
    status: optional(nullable(value => REVIEW_FINDING_STATUSES.some(status => status === value))),
  },
  prepareReviewRun: prepare,
  launchReviewRun: {
    ...prepare, ...execution, clientCommandId: uuid,
    reviewModelTiers: optional(validReviewModelTiers), relaunchOf: optional(validTaskRelaunchSource),
  },
  quickStartReviewRun: { ...reviewRunIdentity, planEnvelopeDigest: digest, ruleVersionId: uuid },
  authorizeReviewRun: {
    ...reviewRunIdentity,
    planDigests: value => Array.isArray(value) &&
      value.every(entry => isRecord(entry) && hasExactKeys(entry, ['categoryId', 'planEnvelopeDigest']) && digest(entry.planEnvelopeDigest)) &&
      validReviewCategoryIds(value.map(entry => entry.categoryId), 0),
  },
  continueReviewRun: reviewRunIdentity,
  cancelReviewRun: reviewRunIdentity,
  generateReviewReport: reviewRunIdentity,
  generateReviewSynthesis: {
    ...reviewRunIdentity, ...choice, clientCommandId: uuid,
    // The shared task input includes relaunchOf. Summary generation never admitted a task relaunch.
    relaunchOf: value => value === undefined,
  },
  recordReviewFindingDisposition: {
    ...reviewRunIdentity, reason: validReviewFindingReason, disposition: value => value === 'ignored',
    findingId: value => typeof value === 'string' && value.length <= 28 && REVIEW_FINDING_ID_PATTERN.test(value),
  },
  inspectReviewFindingOfMark: { bookId: uuid, markId: uuid },
};

export function isReviewOperation(op: string): op is ReviewOperation {
  return Object.hasOwn(frames, op);
}

export function validReviewInput(op: ReviewOperation, input: unknown): boolean {
  const rules = frames[op];
  if (!isRecord(input) || !Object.keys(input).every(key => Object.hasOwn(rules, key)) ||
      !Object.entries<Rule>(rules).every(([key, rule]) => rule(input[key]))) return false;
  if (op !== 'prepareReviewRun' && op !== 'launchReviewRun') return true;
  const categories = input.categoryIds;
  if (!Array.isArray(categories)) return false;
  if (input.decisionId !== undefined && (categories.length !== 1 || categories[0] !== 'factual-review')) return false;
  if (input.evidenceAssuranceLevel !== undefined && !categories.includes('factual-review')) return false;
  const composite = input.procedureDefinition != null;
  if (composite && (input.capturedProcedure != null || input.decisionId !== undefined)) return false;
  if (input.localCheck !== undefined && (categories[0] !== 'local-text-check' || (!composite && categories.length !== 1))) return false;
  return !categories.includes('local-text-check') || (input.localCheck !== undefined && input.capturedProcedure == null &&
    input.seriesId == null && !(Array.isArray(input.materialIds) && input.materialIds.length > 0));
}
