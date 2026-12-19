import { readNativePageIdentity, readSearchSuggestionsIdentity } from '../shared/native-source-link.js';
import { standardTableInputs } from './standard-tables/schemas.js';
import { skillLibraryInput, validTaskSkillChoices } from './skill-library/schemas.js';
import { validProcedureSkills } from './procedures/skill-references.js';
import { isLearningFoundationOperation } from '../shared/protocol/learning.js';
import { MODEL_COMPARISON_OPERATIONS } from '../shared/protocol/model-comparison.js';
import { validBookFindingsFilters } from './book-findings.js';
import { EVIDENCE_ASSURANCE_LEVELS } from '../shared/protocol/factual-verification.js';
import { validLocalOptions } from './review/deterministic/plan.js';
import { validReasoningEffort, validReviewModelTiers, validRuntimeExecutionConfig, validTaskRelaunchSource } from '../shared/runtime-execution-config.js';
import { canonicalPlanEdits } from './analysis/plan-edits.js';
import { validStructureChoice } from '../shared/protocol/import-structure.js';
import { CUSTOM_ANALYSIS_PREPARATION_PURPOSES, type CustomAnalysisPreparationPurpose } from '../shared/protocol/custom-analysis-redo.js';
import { SEARCH_CANDIDATE_IDS } from '../shared/protocol/search-backends.js'; import { MODEL_SERVICE_ROUTES } from '../shared/protocol/model-service.js';
import { MAX_SELECTION_SPAN_BLOCKS } from '../shared/selection-span.js';
import { EDITORIAL_MARK_CATEGORIES } from '../shared/editorial-mark-category.js';
import { MAX_AI_EDIT_LOCK_TARGETS, MAX_SCOPED_AI_EDIT_INSTRUCTION_CHARACTERS } from '../shared/protocol/scoped-edit.js';
import { validateInspectHouseWordListInput, validateSaveHouseWordListInput } from '../shared/protocol/house-word-list.js';
import { validSupervisionInput } from './learning/supervision-directives.js';
import { validCurationBudget } from './learning/curation.js';
import { AnalysisError } from './analysis/canonical.js';
import { baselineAnalysisOutbound } from './analysis/baseline-analysis-wire.js';
import { taskPlanOutbound } from './task-plan.js';
import { oversizedResponsePayloads } from './response-parts.js';
import type { ServiceResponse } from '../shared/protocol.js';
import { isAbsolute } from 'node:path';
import { MAX_SKILL_PACKAGE_BYTES } from './imported-skills.js';
import { clarificationGraphemes } from './analysis/clarifications.js';
import {
  BASELINE_ANALYSIS_MODE_GOALS,
  START_WHEN_ONLINE_TASK_KINDS,
  FEEDBACK_HISTORY_SIGNALS,
  LEARNING_AUDIT_STANDINGS,
  LEARNING_MATERIAL_KINDS,
  MAX_LEARNING_AUDIT_QUERY,
  MAX_LEARNING_REMEDIATION_ITEMS,
  BASELINE_ANALYSIS_UPDATE_MODES,
  MAX_BLOCK_CODE_UNITS,
  MAX_DIALOGUE_PROPOSAL_CHARACTERS,
  MAX_DIALOGUE_QUESTION_CHARACTERS,
  MAX_EDIT_CODE_UNITS,
  MAX_EXPORT_DESTINATION_CODE_UNITS,
  MAX_MARK_BODY_CODE_UNITS,
  MAX_MILESTONE_PURPOSE_CODE_UNITS,
  MAX_PROPOSAL_CONFLICT_UNITS,
  MAX_SERIES_CANDIDATE_QUERY_CHARACTERS,
  MAX_SERIES_KNOWLEDGE_SUBJECT_CHARACTERS,
  MAX_SERIES_KNOWLEDGE_QUERY_CHARACTERS,
  MAX_PUBLICATION_BASIS_CHARACTERS,
  MAX_PRODUCTION_DOCUMENT_DELIVERY_NOTE_CHARACTERS,
  MAX_PRODUCTION_DOCUMENT_RECIPIENT_CHARACTERS,
  MAX_BOOK_DELIVERY_PACKAGE_PURPOSE_CHARACTERS,
  MAX_BOOK_DELIVERY_PACKAGE_DOCUMENT_CHOICES,
  MAX_BOOK_AUTHORS,
  MAX_BOOK_EDITORS,
  MAX_BOOK_PERSON_NAME_CHARACTERS,
  MAX_BOOK_RELATED_PEOPLE,
  MAX_BOOK_SUMMARY_FILTER_CHARACTERS,
  MAINTENANCE_CLASSIFICATIONS,
  LEARNING_MATERIAL_KEY_PATTERN,
  LIBRARY_MATERIAL_KINDS,
  MAX_MATERIAL_VECTOR_CANDIDATES,
  MAX_MATERIAL_VECTOR_QUERY_CODE_UNITS,
  MAX_FRAME_BYTES,
  LIBRARY_REASON_PAGE_UNITS,
  type LibraryMaterialKind,
  MAX_MAINTENANCE_ERRATA_CHARACTERS,
  MAX_MAINTENANCE_EVIDENCE_CHARACTERS,
  MAX_MAINTENANCE_REASON_CHARACTERS,
  MAX_BOOK_DELIVERY_PACKAGE_EXPORT_FILES_LISTED,
  PRODUCTION_DOCUMENT_RECIPIENT_KINDS,
  PRODUCTION_DOCUMENT_PHASE_ACTIONS,
  PRODUCTION_DOCUMENT_PHASE_IDS,
  MAX_PRODUCTION_DOCUMENT_PHASE_REASON_CHARACTERS,
  type ProductionDocumentPhaseAction,
  type ProductionDocumentPhaseId,
  type ProductionDocumentRecipientKind,
  MAX_PUBLICATION_SCOPE_CHARACTERS,
  MAX_REPLACEMENT_EXCLUSIONS,
  MAX_REVIEW_FINDING_REASON_CHARACTERS,
  MAX_REVIEW_RUN_CATEGORIES,
  J03_TASK_GOAL,
  MILESTONE_PURPOSE_KINDS,
  REVIEW_FINDING_ID_PATTERN,
  REVIEW_FINDING_PAGE_KEYS,
  REVIEW_FINDING_SEVERITIES,
  REVIEW_FINDING_STATUSES,
  REVIEW_SCOPE_KINDS,
  TASK_PLAN_KINDS,
  MAX_TASK_INTENT_GOAL_LENGTH,
  MAX_TASK_INTENT_DRAFT_RANGES,
  TASK_INTENT_OUTCOME_CLASSES,
  isReviewCategoryId,
  publicationText,
  SERIES_KNOWLEDGE_CLASSES,
  SERIES_KNOWLEDGE_REUSE_SCOPES,
  type BaselineAnalysisUpdateMode,
  type MilestonePurposeKind,
  type ReviewFindingSeverity,
  type ReviewFindingStatus,
  type ReviewScopeKind,
  type ServiceRequest,
  type TaskPlanKind,
} from '../shared/protocol.js';
import { MAX_WRITING_MATERIALS, USAGE_GROUPINGS, USAGE_RANGES } from '../shared/protocol.js';
import { SERIES_EXCLUSION_ACTIONS, SERIES_EXCLUSION_TARGET_KINDS, type SeriesExclusionAction, type SeriesExclusionTargetKind } from '../shared/protocol.js';
import { BACKGROUND_ANALYSIS_CEILING_MAX, FACTUAL_VERIFICATION_OUTCOMES, VERIFICATION_REVIEW_DISPOSITIONS } from '../shared/protocol.js';
import { CONFLICT_RESOLUTIONS, type ConflictResolution } from '../shared/conflict-units.js';
import { readBookBriefFields, readBookBriefLaunchChoice } from '../shared/protocol/book-brief.js';
import { isPersonIdentityOperation, validPersonIdentityInput } from './people/person-frames.js';
import { isReturnedReviewOperation, validReturnedReviewInput } from './returned/review-frames.js';
import { isWholeReviewOperation, validWholeReviewInput } from './whole-review-frames.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** Outbound mapping precedes the unchanged hard frame guard. Only an oversized memory-library answer has more than one frame. */
export function* serviceResponseFrames(response: ServiceResponse): Generator<Buffer> {
  let mapped: unknown;
  try { mapped = taskPlanOutbound(baselineAnalysisOutbound(response)); }
  catch (error) {
    if (!(error instanceof AnalysisError)) throw error;
    mapped = { id: response.id, ok: false, error: { code: error.code, message: error.message } };
  }
  const whole = Buffer.from(JSON.stringify(mapped), 'utf8');
  for (const payload of whole.length > MAX_FRAME_BYTES && response.ok ? oversizedResponsePayloads(response, whole) : [whole]) {
    if (payload.length === 0 || payload.length > MAX_FRAME_BYTES) throw new ProtocolError(response.id);
    const frame = Buffer.allocUnsafe(4 + payload.length);
    frame.writeUInt32BE(payload.length, 0);
    payload.copy(frame, 4);
    yield frame;
  }
}
export const encodeServiceResponse = (response: ServiceResponse): Buffer => Buffer.concat([...serviceResponseFrames(response)]);

export class ProtocolError extends Error {
  readonly code = 'PROTOCOL_INVALID';

  constructor(readonly requestId = 'invalid') {
    super('服务请求格式无效。');
    this.name = 'ProtocolError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function isSafeInteger(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function procedureDefinitionPin(candidate: unknown): boolean {
  return isRecord(candidate) && hasExactKeys(candidate, ['procedureId', 'version', 'digest']) &&
    isBoundedString(candidate.procedureId, 160) && isSafeInteger(candidate.version, 1) && typeof candidate.digest === 'string' && /^[a-f0-9]{64}$/u.test(candidate.digest);
}

function isBoundedString(value: unknown, maximum: number, allowEmpty = false): value is string {
  return typeof value === 'string' && value.isWellFormed() && value.length <= maximum && (allowEmpty || value.length > 0);
}

function validGlobalAgentPins(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 12 && value.every((pin) => isRecord(pin) && hasExactKeys(pin, ['itemId', 'revisionId']) &&
    isBoundedString(pin.itemId, 180) && isBoundedString(pin.revisionId, 180));
}

/** A scoped Global Agent turn's explicit Books and exact procedure versions (#1171); absent keeps the no-tools turn. */
function validGlobalAgentScope(value: unknown): boolean {
  return value === undefined || (isRecord(value) && hasExactKeys(value, ['bookIds', 'procedures']) &&
    Array.isArray(value.bookIds) && value.bookIds.length <= 8 && value.bookIds.every(validUuid) &&
    Array.isArray(value.procedures) && value.procedures.length <= 8 && value.procedures.every((pin) => isRecord(pin) &&
      hasExactKeys(pin, ['procedureId', 'version', 'digest']) && isBoundedString(pin.procedureId, 200) && isSafeInteger(pin.version, 1) &&
      typeof pin.digest === 'string' && HEX_DIGEST_PATTERN.test(pin.digest)));
}

function requireInput(value: unknown, keys: readonly string[], requestId: string): Record<string, unknown> {
  if (!isRecord(value) || !hasExactKeys(value, keys)) throw new ProtocolError(requestId);
  return value;
}

/** Every required key, and nothing beyond them but the optional ones. */
function requireInputWithOptional(value: unknown, required: readonly string[], optional: readonly string[], requestId: string): Record<string, unknown> {
  if (!isRecord(value) || !required.every((key) => Object.hasOwn(value, key)) ||
      !Object.keys(value).every((key) => required.includes(key) || optional.includes(key))) {
    throw new ProtocolError(requestId);
  }
  return value;
}

/** An optional key is absent, `null`, or a value the check accepts. */
function optionalOrNull(input: Record<string, unknown>, key: string, check: (value: unknown) => boolean): boolean {
  return !Object.hasOwn(input, key) || input[key] === null || check(input[key]);
}

const MARK_BLOCK_PATTERN = /^blk_[0-9a-f]{24}$/;

/** A feedback reason (Issue #94, S38): `null`, or one choice with the editor's words or none. */
function validFeedbackReason(value: unknown): boolean {
  return value === null || (isRecord(value) && hasExactKeys(value, ['choice', 'text']) && isBoundedString(value.choice, 40) &&
    /^[a-z][a-z-]{0,39}$/u.test(value.choice) && (value.text === null || isBoundedString(value.text, 4_000, true)));
}

const EVALUATION_TEXT_CODE_UNITS = 16_000;

function optionalText(value: unknown): boolean {
  return value === null || isBoundedString(value, EVALUATION_TEXT_CODE_UNITS, true);
}

/**
 * Why the editor departs from AI7's 初评 of one item (Issue #429, S81b1): absent, `null`, or reasons from the closed five with
 * the editor's words; the store holds them to the item and the version.
 */
function validEvaluationAdjustment(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return isRecord(value) && hasExactKeys(value, ['reasons', 'note']) && Array.isArray(value.reasons) && value.reasons.length <= 5 &&
    value.reasons.every((reason) => reason === 'too-high' || reason === 'too-low' || reason === 'insufficient-basis' || reason === 'missed-aspect' || reason === 'own') &&
    optionalText(value.note);
}

/**
 * One 评估 version's content (Issue #429, S81a): its items, risks and lists of their closed shapes, each field present; the
 * store holds them to the profile, the scale and the bounds.
 */
function validEvaluationContent(value: unknown): boolean {
  // 🔒 锁定 (Issue #1412): `aiLocked`, present only when some part is locked, names items and 总评/主要优点/主要问题; the store
  // holds each name to the profile.
  if (!isRecord(value) || !hasExactKeys(value, ['items', 'risks', 'readiness', 'strengths', 'weaknesses', 'verdict', 'conclusion', ...('aiLocked' in value ? ['aiLocked'] : [])])) return false;
  if ('aiLocked' in value && !(Array.isArray(value.aiLocked) && value.aiLocked.length >= 1 && value.aiLocked.length <= 40 &&
    value.aiLocked.every((key) => isBoundedString(key, 64)))) return false;
  const lines = (list: unknown): boolean => Array.isArray(list) && list.length <= 64 && list.every((line) => isBoundedString(line, 2_000, true));
  return Array.isArray(value.items) && value.items.length <= 32 && value.items.every((item) => isRecord(item) &&
      hasExactKeys(item, ['itemId', 'score', 'notRated', 'comment', ...('adjustment' in item ? ['adjustment'] : [])]) && isBoundedString(item.itemId, 64) &&
      (item.score === null || (typeof item.score === 'number' && Number.isFinite(item.score))) && optionalText(item.notRated) && optionalText(item.comment) &&
      validEvaluationAdjustment(item.adjustment)) &&
    Array.isArray(value.risks) && value.risks.length <= 16 && value.risks.every((risk) => isRecord(risk) &&
      hasExactKeys(risk, ['riskId', 'level', 'statement', 'reviewed']) && isBoundedString(risk.riskId, 64) &&
      (risk.level === null || risk.level === 'low' || risk.level === 'medium' || risk.level === 'high') && optionalText(risk.statement) &&
      typeof risk.reviewed === 'boolean') &&
    lines(value.readiness) && lines(value.strengths) && lines(value.weaknesses) && optionalText(value.verdict) &&
    (value.conclusion === null || value.conclusion === 'recommend' || value.conclusion === 'revise' || value.conclusion === 'defer' || value.conclusion === 'reject');
}

/**
 * One 资料库 decision (Issue #427, S79c): an attribution to one Book or to the house, or a Learning Eligibility choice with
 * its optional note — each of exactly its own keys. Whether the Book exists and the choice fits the attribution is the store's.
 */
function validLibraryDecision(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === 'attribution') {
    if (!hasExactKeys(value, ['kind', 'attribution']) || !isRecord(value.attribution)) return false;
    const attribution = value.attribution;
    return attribution.scope === 'house'
      ? hasExactKeys(attribution, ['scope'])
      : attribution.scope === 'book' && hasExactKeys(attribution, ['scope', 'bookId']) &&
        isBoundedString(attribution.bookId, 36) && UUID_PATTERN.test(attribution.bookId);
  }
  if (value.kind === 'not-used') return hasExactKeys(value, ['kind']);
  return value.kind === 'eligibility' && hasExactKeys(value, ['kind', 'choice', 'reason']) &&
    (value.choice === 'book' || value.choice === 'house' || value.choice === 'excluded' || value.choice === 'deferred') &&
    (value.reason === null || isBoundedString(value.reason, MAX_FRAME_BYTES, true));
}

/** A Series Knowledge Candidate's item (Issue #63, S28b): a new one by name and class, or one existing item by identity. */
function validKnowledgeTarget(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === 'new') {
    return hasExactKeys(value, ['kind', 'subject', 'knowledgeClass']) && isBoundedString(value.subject, 400) &&
      (SERIES_KNOWLEDGE_CLASSES as readonly unknown[]).includes(value.knowledgeClass);
  }
  return value.kind === 'existing' && hasExactKeys(value, ['kind', 'itemId']) && validUuid(value.itemId);
}

/** The manuscript span a candidate cites, as a mark names its range, or `null` for the editor's own words. */
function validKnowledgeSpan(value: unknown, textLimit = MAX_BLOCK_CODE_UNITS): boolean {
  if (value === null) return true;
  return isRecord(value) && hasExactKeys(value, [
    'manuscriptId', 'branchId', 'windowStartBlockId', 'baseRevisionId', 'expectedJournalSequence', 'blockId', 'baseBlockDigest', 'fromGrapheme',
    'toGrapheme', 'selectedText',
  ]) && validMarkBinding(value) && isBoundedString(value.baseRevisionId, 36) && UUID_PATTERN.test(value.baseRevisionId) &&
    isSafeInteger(value.expectedJournalSequence, 0) && isBoundedString(value.blockId, 28) && MARK_BLOCK_PATTERN.test(value.blockId) &&
    isBoundedString(value.baseBlockDigest, 64) && HEX_DIGEST_PATTERN.test(value.baseBlockDigest) && isSafeInteger(value.fromGrapheme, 0) &&
    isSafeInteger(value.toGrapheme, 1) && isBoundedString(value.selectedText, textLimit);
}

/**
 * The words the AI7 actions take (Issue #1176): a range as a mark names it, with — across paragraphs — the span of every block
 * it covers, each block's pin exactly. The owners check that the span is where it says.
 */
function validSelection(value: unknown): boolean {
  if (!isRecord(value) || !('span' in value)) return validKnowledgeSpan(value);
  const { span, ...range } = value;
  return validKnowledgeSpan(range, MAX_BLOCK_CODE_UNITS * MAX_SELECTION_SPAN_BLOCKS) && Array.isArray(span) && span.length >= 2 && span.length <= MAX_SELECTION_SPAN_BLOCKS && span.every((pin) =>
    isRecord(pin) && hasExactKeys(pin, ['blockId', 'blockDigest', 'fromGrapheme', 'toGrapheme']) && isBoundedString(pin.blockId, 28) &&
    MARK_BLOCK_PATTERN.test(pin.blockId) && isBoundedString(pin.blockDigest, 64) && HEX_DIGEST_PATTERN.test(pin.blockDigest) &&
    isSafeInteger(pin.fromGrapheme, 0) && isSafeInteger(pin.toGrapheme, 0));
}

function validMarkBinding(input: Record<string, unknown>): boolean {
  return isBoundedString(input.manuscriptId, 36) && UUID_PATTERN.test(input.manuscriptId) &&
    isBoundedString(input.branchId, 36) && UUID_PATTERN.test(input.branchId) &&
    isBoundedString(input.windowStartBlockId, 28) && MARK_BLOCK_PATTERN.test(input.windowStartBlockId);
}

function validMarkKind(value: unknown): boolean {
  return value === 'change-suggestion' || value === 'annotation' || value === 'editor-note' || value === 'personal-highlight';
}

function validHighlightColor(value: unknown): boolean {
  return value === null || value === 1 || value === 2 || value === 3;
}

/** 图书交付包's ticked documents (Issue #1405): absent, or distinct documents each at one revision, within the bound. */
function validPackageDocumentChoices(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > MAX_BOOK_DELIVERY_PACKAGE_DOCUMENT_CHOICES) return false;
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry) || Object.keys(entry).length !== 2 || !validUuid(entry['documentId']) || !validUuid(entry['revisionId'])) return false;
    if (seen.has(entry['documentId'])) return false;
    seen.add(entry['documentId']);
  }
  return true;
}

/** 换模型试读 (#1937): one finding, the editor's choice for this one reading, and for a start the command and the receipt it read. */
function validModelComparisonInput(op: string, input: unknown): boolean {
  if (!isRecord(input) || !validUuid(input.reviewRunId) || !isBoundedString(input.findingId, 28) || !REVIEW_FINDING_ID_PATTERN.test(input.findingId)) return false;
  const config = input.executionConfig, chosen = config !== undefined && validRuntimeExecutionConfig(config);
  if (op === 'inspectModelComparison' || op === 'stopModelComparison') return hasExactKeys(input, ['reviewRunId', 'findingId']);
  if (op === 'previewModelComparison') return hasExactKeys(input, ['reviewRunId', 'findingId', ...('executionConfig' in input ? ['executionConfig'] : [])]) && (config === undefined || chosen);
  return hasExactKeys(input, ['reviewRunId', 'findingId', 'clientCommandId', 'executionConfig', 'receipt']) && chosen && validUuid(input.clientCommandId) &&
    typeof input.receipt === 'string' && /^[0-9a-f]{64}$/u.test(input.receipt);
}

function validUuid(value: unknown): value is string {
  return isBoundedString(value, 36) && UUID_PATTERN.test(value);
}

/** One unit of a Resolution Draft: a resolution or `null`, and words — possibly none — only when edited. */
function validConflictUnitResolution(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, ['resolution', 'text'])) return false;
  if (value.resolution === null) return value.text === null;
  if (!CONFLICT_RESOLUTIONS.includes(value.resolution as ConflictResolution)) return false;
  return value.resolution === 'edited' ? isBoundedString(value.text, MAX_MARK_BODY_CODE_UNITS, true) : value.text === null;
}

/** Distinct category identities, between `minimum` and the most one Review Run request names. */
function validReviewCategoryIds(values: readonly unknown[], minimum: number): boolean {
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
    ? isBoundedString(value.fromChapterBlockId, 28) && MARK_BLOCK_PATTERN.test(value.fromChapterBlockId) &&
      isBoundedString(value.toChapterBlockId, 28) && MARK_BLOCK_PATTERN.test(value.toChapterBlockId)
    : value.fromChapterBlockId === null && value.toChapterBlockId === null;
}

/**
 * 忽略并说明's reason: not blank, and at most the reason's characters once trimmed. The raw text may
 * carry the whitespace the store trims, so its own ceiling leaves room for that and for characters
 * outside the Basic Multilingual Plane.
 */
function validReviewFindingReason(value: unknown): boolean {
  if (!isBoundedString(value, MAX_REVIEW_FINDING_REASON_CHARACTERS * 4)) return false;
  const reason = value.trim();
  return reason.length > 0 && [...reason].length <= MAX_REVIEW_FINDING_REASON_CHARACTERS;
}

/**
 * 发稿范围 or 依据: not blank, and at most `maximum` characters once normalized and trimmed, counted as the
 * store counts them. The raw text may carry the whitespace the store trims and characters outside the
 * Basic Multilingual Plane, so its own ceiling leaves room for both.
 */
/** A house type's identity: lower-case words joined by hyphens, as the type configuration spells them. */
function validProductionDocumentTypeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64;
}

function validPublicationText(value: unknown, maximum: number): boolean {
  return isBoundedString(value, maximum * 4) && publicationText(value, maximum) !== null;
}

/** One later step of a 维护事项 (Issue #426, S68a): a link by its identity, or a conclusion with its status and words. */
function validMaintenanceStep(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === 'link-proposal') return hasExactKeys(value, ['kind', 'markId']) && validUuid(value.markId);
  if (value.kind === 'link-publication') return hasExactKeys(value, ['kind', 'publicationVersionId']) && validUuid(value.publicationVersionId);
  return value.kind === 'conclude' && hasExactKeys(value, ['kind', 'status', 'outcome']) &&
    (value.status === 'unresolved' || value.status === 'complete') && validPublicationText(value.outcome, MAX_MAINTENANCE_REASON_CHARACTERS);
}

/** The version an export names: the current revision, or one milestone by its identity (Issue #413). */
/** One of the three export formats (Issue #500, S64b). */
function validExportFormat(value: unknown): boolean {
  return value === 'docx' || value === 'pdf' || value === 'markdown';
}

function validExportTarget(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === 'current') return hasExactKeys(value, ['kind']);
  if (value.kind === 'revision') return hasExactKeys(value, ['kind', 'revisionId']) && validUuid(value.revisionId);
  // One recorded version of a 审阅报告 (Issue #500, S64b part 2).
  if (value.kind === 'report') return hasExactKeys(value, ['kind', 'reportId']) && validUuid(value.reportId);
  // One saved version of a Production Document (Issue #415, S66b).
  if (value.kind === 'document') return hasExactKeys(value, ['kind', 'documentId', 'revisionId']) && validUuid(value.documentId) && validUuid(value.revisionId);
  return value.kind === 'milestone' && hasExactKeys(value, ['kind', 'milestoneId']) && validUuid(value.milestoneId);
}

/** 含批注, 含修改建议（作为修订） and 含备注, each a switch and nothing else (V2-UX-EXP-023). */
function validExportOptions(value: unknown): boolean {
  return isRecord(value) && hasExactKeys(value, ['includeAnnotations', 'includeSuggestions', 'includeEditorNotes']) &&
    typeof value.includeAnnotations === 'boolean' && typeof value.includeSuggestions === 'boolean' &&
    typeof value.includeEditorNotes === 'boolean';
}

/** A package export's 含批注 and 含修改建议, each a switch and nothing else; 备注 never go with a package (Issue #416). */
function validPackageExportOptions(value: unknown): boolean {
  return isRecord(value) && hasExactKeys(value, ['includeAnnotations', 'includeSuggestions']) &&
    typeof value.includeAnnotations === 'boolean' && typeof value.includeSuggestions === 'boolean';
}

function validRecoverySelection(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (value.kind === 'journal' && hasExactKeys(value, ['kind'])) ||
    (value.kind === 'checkpoint' && hasExactKeys(value, ['kind'])) ||
    (value.kind === 'snapshot' && hasExactKeys(value, ['kind', 'snapshotId']) &&
      isBoundedString(value.snapshotId, 36) && UUID_PATTERN.test(value.snapshotId));
}

function validRecoveryWindowTarget(value: unknown): boolean {
  return isRecord(value) && (
    (value.kind === 'start' && hasExactKeys(value, ['kind'])) ||
    (value.kind === 'after' && hasExactKeys(value, ['kind', 'position']) && isSafeInteger(value.position, 1))
  );
}

/** The instant a 资料库 page starts after: an arrival's own, as the store writes it. */
const LIBRARY_CURSOR_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/** The instant a page starts after — a 学习准入 material's, a 书系 member's or record's — as the store writes it. */
const CURSOR_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/**
 * A Learning Material's place, checked by its kind (Issue #61 review): a 修改建议's decision, an analysis item, or a 审阅
 * finding whose `rvf_` identity has an underscore — which a single character class for every kind once refused.
 */
function validLearningMaterialKey(value: unknown): boolean {
  return isBoundedString(value, 160) && LEARNING_MATERIAL_KEY_PATTERN.test(value);
}

/** What every start of a review may choose beside its scope, checked by the one rule wherever the start is named from. */
function validReviewExecution(input: Record<string, unknown>): boolean {
  return [input.previewed, input.confirmedWithoutChapters].every((value) => value === undefined || (isBoundedString(value, 64) && HEX_DIGEST_PATTERN.test(value))) &&
    validTaskSkillChoices(input.skills) && (input.brief === undefined || readBookBriefLaunchChoice(input.brief) !== null) &&
    (input.rememberedChoice === undefined || typeof input.rememberedChoice === 'boolean') &&
    (input.executionConfig === undefined || validRuntimeExecutionConfig(input.executionConfig)) &&
    (input.startWhen === undefined || input.startWhen === 'now' || input.startWhen === 'idle' || input.startWhen === 'when-online') &&
    (input.evidenceAssuranceLevel === undefined || EVIDENCE_ASSURANCE_LEVELS.some(level => level === input.evidenceAssuranceLevel)) &&
    (input.planEdits === undefined || (isRecord(input.planEdits) &&
      Object.keys(input.planEdits).every(key => ['removedSteps', 'disallowedAdaptations', 'askFirstAdaptations', 'runBudgetCeiling'].includes(key)) &&
      canonicalPlanEdits({ removedSteps: input.planEdits.removedSteps, disallowedAdaptations: input.planEdits.disallowedAdaptations,
        askFirstAdaptations: input.planEdits.askFirstAdaptations, runBudgetCeiling: input.planEdits.runBudgetCeiling }) !== null));
}

export function decodeRequest(frame: Uint8Array): ServiceRequest {
  let value: unknown;
  try {
    value = JSON.parse(textDecoder.decode(frame));
  } catch {
    throw new ProtocolError();
  }
  const tentativeId = isRecord(value) && isBoundedString(value.id, 64) ? value.id : 'invalid';
  if (!isRecord(value) || !hasExactKeys(value, ['id', 'op', 'input']) || !UUID_PATTERN.test(tentativeId)) {
    throw new ProtocolError(tentativeId);
  }
  const { op } = value;
  if (typeof op !== 'string') throw new ProtocolError(tentativeId);
  if (isLearningFoundationOperation(op) && isRecord(value.input)) return value as ServiceRequest;
  if ((MODEL_COMPARISON_OPERATIONS as readonly string[]).includes(op)) {
    if (!validModelComparisonInput(op, value.input)) throw new ProtocolError(tentativeId);
    return value as unknown as ServiceRequest;
  }
  if (isWholeReviewOperation(op)) {
    if (!validWholeReviewInput(op, value.input)) throw new ProtocolError(tentativeId);
    return value as unknown as ServiceRequest;
  }
  if (isPersonIdentityOperation(op)) {
    if (!validPersonIdentityInput(op, value.input)) throw new ProtocolError(tentativeId);
    return value as unknown as ServiceRequest;
  }
  if (isReturnedReviewOperation(op)) {
    if (!validReturnedReviewInput(op, value.input) || ((op === 'previewContinuation' || op === 'launchContinuation') && !validReviewExecution(value.input as Record<string, unknown>))) throw new ProtocolError(tentativeId);
    return value as unknown as ServiceRequest;
  }

  switch (op) {
    case 'previewTaskLaunch': {
      const input = value.input;
      if (!isRecord(input) || Object.keys(input).some(key => key !== 'bookId' && key !== 'launch') || !validUuid(input.bookId) ||
          !isRecord(input.launch) || Object.keys(input.launch).some(key => key !== 'operation' && key !== 'input') ||
          !['launchBaselineAnalysis', 'launchCustomAnalysis', 'launchWritingTask', 'launchInitialEvaluation', 'launchReadersReport', 'launchEvaluationRewrite', 'launchReviewRun', 'startScopedAiEdit'].includes(String(input.launch.operation)) ||
          !isRecord(input.launch.input) || Object.hasOwn(input.launch.input, 'bookId')) throw new ProtocolError(tentativeId);
      decodeRequest(Buffer.from(JSON.stringify({ id: tentativeId, op: input.launch.operation, input: { ...input.launch.input, bookId: input.bookId } })));
      break;
    }
    case 'launchBaselineAnalysis':
    case 'launchCustomAnalysis':
    case 'launchWritingTask':
    case 'launchInitialEvaluation':
    case 'launchReadersReport':
    case 'launchEvaluationRewrite': {
      if (!isRecord(value.input)) throw new ProtocolError(tentativeId);
      const { clientCommandId, executionConfig, rememberedChoice, planEdits, startWhen, relaunchOf, redoOf, previewed, ...rest } = value.input;
      if (previewed !== undefined && !(isBoundedString(previewed, 64) && HEX_DIGEST_PATTERN.test(previewed))) throw new ProtocolError(tentativeId);
      const { skills, ...task } = op === 'launchBaselineAnalysis' ? rest : { ...rest, skills: undefined };
      if (op === 'launchBaselineAnalysis' ? !validTaskSkillChoices(skills) : Object.hasOwn(rest, 'skills')) throw new ProtocolError(tentativeId);
      if (relaunchOf !== undefined && !validTaskRelaunchSource(relaunchOf) || redoOf !== undefined && redoOf !== null && !validUuid(redoOf)) throw new ProtocolError(tentativeId);
      if (startWhen !== undefined && startWhen !== 'now' && startWhen !== 'idle' && startWhen !== 'when-online') throw new ProtocolError(tentativeId);
      if (planEdits !== undefined && (!isRecord(planEdits) ||
          !Object.keys(planEdits).every(key => ['removedSteps', 'disallowedAdaptations', 'askFirstAdaptations', 'runBudgetCeiling', 'evidenceAssuranceLevel'].includes(key)) || canonicalPlanEdits({
            removedSteps: planEdits.removedSteps, disallowedAdaptations: planEdits.disallowedAdaptations, askFirstAdaptations: planEdits.askFirstAdaptations,
            runBudgetCeiling: planEdits.runBudgetCeiling, evidenceAssuranceLevel: planEdits.evidenceAssuranceLevel,
          }) === null)) throw new ProtocolError(tentativeId);
      if (op === 'launchBaselineAnalysis' && Object.hasOwn(task, 'reconfirm')) throw new ProtocolError(tentativeId);
      if (!validUuid(clientCommandId) || (executionConfig !== undefined && !validRuntimeExecutionConfig(executionConfig)) ||
          (rememberedChoice !== undefined && typeof rememberedChoice !== 'boolean')) throw new ProtocolError(tentativeId);
      // The task's existing input validator owns its editorial contract; launch metadata is validated above.
      decodeRequest(Buffer.from(JSON.stringify({ id: tentativeId, op: op.replace(/^launch/u, 'prepare'),
        input: op === 'launchBaselineAnalysis' ? { ...task, reconfirm: false, ...(redoOf === undefined ? {} : { redoOf }) } : task })));
      break;
    }
    case 'ready':
    case 'getStartup':
    case 'getImportStartup':
    case 'listPriorWork':
    case 'getModelServiceStoredState':
    case 'clearFlashModel':
    case 'getSearchBackendSettings':
    // 待我处理 (Issue #424) reads across every Book, so it names none.
    case 'inspectGlobalAgent':
    case 'inspectGlobalAttention':
    case 'inspectTaskOverview':
    case 'runReconnectPreflight':
    case 'inspectDefaultExecutionRules':
    // 知识库 › 工序与规则's 工序 (Issue #427, S79d) are the house's, so the read names no Book.
    case 'inspectKnowledgeProcedures':
    // 知识库 › 工序与规则's 可复用工序 and 开发建议 (Issue #65, S30) are the house's too.
    case 'inspectCapturedProcedures':
    case 'shutdown': {
      requireInput(value.input, [], tentativeId);
      break;
    }
    case 'controlAllTasks': {
      const input = requireInput(value.input, ['action'], tentativeId);
      if (input.action !== 'pause' && input.action !== 'resume') throw new ProtocolError(tentativeId);
      break;
    }
    case 'reorderQueuedRun': {
      const input = requireInput(value.input, ['runRecordId', 'position'], tentativeId);
      if (!validUuid(input.runRecordId) || !isSafeInteger(input.position, 1)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'startQuickTasks': {
      const input = requireInput(value.input, ['tasks'], tentativeId);
      if (!Array.isArray(input.tasks) || input.tasks.length > 64) throw new ProtocolError(tentativeId);
      for (const task of input.tasks) {
        if (!isRecord(task) || !hasExactKeys(task, ['bookId', 'procedureId', ...(task.repeat === undefined ? [] : ['repeat'])]) || !validUuid(task.bookId) || !isBoundedString(task.procedureId, 160)) throw new ProtocolError(tentativeId);
        if (task.repeat !== undefined && (!isRecord(task.repeat) || !hasExactKeys(task.repeat, ['kind', 'ref']) ||
          !['baseline-analysis', 'review-run', 'initial-evaluation', 'readers-report', 'evaluation-rewrite', 'writing'].includes(String(task.repeat.kind)) || !validUuid(task.repeat.ref))) throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectEvaluationProfiles': {
      const input = requireInputWithOptional(value.input, [], ['before'], tentativeId);
      if (input.before !== undefined && input.before !== null && (typeof input.before !== 'number' || !Number.isSafeInteger(input.before) || input.before < 1)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveEvaluationProfile': {
      const input = requireInput(value.input, ['expectedSha256', 'items', 'readiness'], tentativeId);
      if (!isBoundedString(input.expectedSha256, 64) || !HEX_DIGEST_PATTERN.test(input.expectedSha256) || !Array.isArray(input.items) || input.items.length > 10 || !Array.isArray(input.readiness) || input.readiness.length > 20) throw new ProtocolError(tentativeId);
      for (const item of input.items) {
        if (!isRecord(item) || !hasExactKeys(item, ['itemId', 'label', 'description']) || (item.itemId !== null && !isBoundedString(item.itemId, 80)) || !isBoundedString(item.label, 160) || typeof item.description !== 'string' || item.description.length > 4000) throw new ProtocolError(tentativeId);
      }
      if (!input.readiness.every((line) => isBoundedString(line, 1600))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'resolveBookWorkbenchRoute': {
      if (!isRecord(value.input)) throw new ProtocolError(tentativeId);
      const input = value.input;
      const valid = input.kind === 'book'
        ? (hasExactKeys(input, ['kind', 'bookId']) ||
            (hasExactKeys(input, ['kind', 'bookId', 'feedbackEntryId']) && validLearningMaterialKey(input.feedbackEntryId)) ||
            (hasExactKeys(input, ['kind', 'bookId', 'learningMaterialKey']) && validLearningMaterialKey(input.learningMaterialKey))) &&
          isBoundedString(input.bookId, 36) && UUID_PATTERN.test(input.bookId)
        : input.kind === 'revision' &&
          hasExactKeys(input, ['kind', 'revisionId']) &&
          isBoundedString(input.revisionId, 36) && UUID_PATTERN.test(input.revisionId);
      if (!valid) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getHistoricalRevision': {
      const input = requireInput(value.input, ['revisionId', 'cursor'], tentativeId);
      if (!isBoundedString(input.revisionId, 36) || !UUID_PATTERN.test(input.revisionId) ||
          !(input.cursor === null || isBoundedString(input.cursor, 1_024))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'saveModelServiceProxy': {
      if (!isRecord(value.input)) throw new ProtocolError(tentativeId);
      const { probeRoute, ...input } = value.input;
      if (probeRoute !== undefined && !(MODEL_SERVICE_ROUTES as readonly unknown[]).includes(probeRoute)) throw new ProtocolError(tentativeId);
      if (!isRecord(input) || !(input.mode === 'direct' && hasExactKeys(input, ['mode']) ||
          input.mode === 'proxy' && hasExactKeys(input, ['mode', 'protocol', 'hostPort']) &&
          (input.protocol === 'http' || input.protocol === 'https') && isBoundedString(input.hostPort, 300))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'selectSearchBackend':
    case 'removeSearchBackendCredential': {
      // Issue #1226: `role: 'fallback'` names the 备用来源, whose `null` clears it; a candidate id is never a backend here.
      const input = op === 'selectSearchBackend' ? requireInputWithOptional(value.input, ['backendId'], ['role', 'alwaysUseSelectedBackend'], tentativeId) : requireInput(value.input, ['backendId'], tentativeId);
      if (input.alwaysUseSelectedBackend !== undefined && (typeof input.alwaysUseSelectedBackend !== 'boolean' || input.role !== undefined)) throw new ProtocolError(tentativeId);
      if ((input.role !== undefined && input.role !== 'fallback') || !(input.role === 'fallback' && input.backendId === null) && (!isBoundedString(input.backendId, 80) || !/^search-[a-z][a-z0-9-]*$/u.test(input.backendId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'probeSearchBackend': {
      // The candidate is a closed identifier (Issue #1055); a query, URL, body or credential field is never the caller's.
      const input = requireInputWithOptional(value.input, ['backendId'], ['candidateId'], tentativeId);
      if (!isBoundedString(input.backendId, 80) || !/^search-[a-z][a-z0-9-]*$/u.test(input.backendId) ||
          (input.candidateId !== undefined && !(SEARCH_CANDIDATE_IDS as readonly unknown[]).includes(input.candidateId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveSearchBackendCredential': {
      const input = requireInput(value.input, ['backendId', 'credentialReference', 'credentialOperationState'], tentativeId);
      if (!isBoundedString(input.backendId, 80) || !/^search-[a-z][a-z0-9-]*$/u.test(input.backendId) ||
          !(input.credentialReference === null || (isBoundedString(input.credentialReference, 36) && UUID_PATTERN.test(input.credentialReference))) ||
          !['ready', 'missing', 'needs-attention'].includes(input.credentialOperationState as string)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveModelServiceConnection': {
      const input = requireInput(
        value.input,
        ['route', 'connectionName', 'credentialReference', 'credentialOperationState'],
        tentativeId,
      );
      if (!(MODEL_SERVICE_ROUTES as readonly unknown[]).includes(input.route) || !isBoundedString(input.connectionName, 80) ||
          !(input.credentialReference === null || (isBoundedString(input.credentialReference, 36) && UUID_PATTERN.test(input.credentialReference))) ||
          (input.credentialOperationState !== 'ready' && input.credentialOperationState !== 'needs-attention')) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // The route new Tasks use (Issues #811, #1225): one of the Model Service routes.
    case 'selectFastRoleModel':
    case 'selectMainRoleModel':
    case 'selectBothRoleModels':
    case 'selectUnderlyingModel':
    case 'selectProModel':
    case 'selectFlashModel':
    case 'testModelServiceConnection': {
      if (value.op === 'selectUnderlyingModel' && isRecord(value.input) && value.input.inherit === true) {
        const input = requireInput(value.input, ['roleId', 'inherit'], tentativeId);
        if (input.roleId !== 'underlying-pro' && input.roleId !== 'underlying-flash') throw new ProtocolError(tentativeId);
        break;
      }
      const input = requireInputWithOptional(value.input, ['route', 'modelId'], value.op === 'selectBothRoleModels' ? ['reasoningEffort', 'fastReasoningEffort'] : value.op === 'selectUnderlyingModel' ? ['reasoningEffort', 'roleId'] : ['reasoningEffort'], tentativeId);
      if (value.op === 'selectUnderlyingModel' && input.roleId !== 'underlying-pro' && input.roleId !== 'underlying-flash') throw new ProtocolError(tentativeId);
      if (!(MODEL_SERVICE_ROUTES as readonly unknown[]).includes(input.route) || !isBoundedString(input.modelId, 128)) throw new ProtocolError(tentativeId);
      if (input.reasoningEffort !== undefined && !validReasoningEffort(input.reasoningEffort)) throw new ProtocolError(tentativeId);
      if (input.fastReasoningEffort !== undefined && !validReasoningEffort(input.fastReasoningEffort)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'refreshModelServiceModels':
    case 'selectModelServiceRoute': {
      const input = requireInput(value.input, ['route'], tentativeId);
      if (!(MODEL_SERVICE_ROUTES as readonly unknown[]).includes(input.route)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'setModelServiceCredentialState': {
      const input = requireInput(value.input, ['credentialReference', 'credentialOperationState'], tentativeId);
      if (!isBoundedString(input.credentialReference, 36) || !UUID_PATTERN.test(input.credentialReference) ||
          !['ready', 'missing', 'needs-attention'].includes(input.credentialOperationState as string)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 知识库 › 范例 (Issue #427, S79b) reads the published Books a page at a time, so it names none: only where the page
    // starts, as 书库's does.
    case 'previewImportedExemplar': {
      const input = requireInput(value.input, ['path'], tentativeId);
      if (!isBoundedString(input.path, 32768) || !isAbsolute(input.path)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'importEarlierExemplar': {
      const input = requireInput(value.input, ['previewId', 'bookId', 'bookTitle', 'authors', 'editors', 'typeId', 'expectedVersion'], tentativeId);
      if (!validUuid(input.previewId) || !(input.bookId === null || validUuid(input.bookId)) ||
          !isBoundedString(input.bookTitle, 180) || !isBoundedString(input.typeId, 64) ||
          !Array.isArray(input.authors) || !Array.isArray(input.editors) ||
          input.authors.length > 20 || input.editors.length > 20 ||
          ![...input.authors, ...input.editors].every((name) => isBoundedString(name, 200)) ||
          !Number.isSafeInteger(input.expectedVersion) || (input.expectedVersion as number) < 0) throw new ProtocolError(tentativeId);
      break;
    }
    case 'decideImportedExemplar': {
      const input = requireInput(value.input, ['revisionId', 'revisionDigest', 'expectedDecisions', 'choice'], tentativeId);
      if (!validUuid(input.revisionId) || !isBoundedString(input.revisionDigest, 64) || !HEX_DIGEST_PATTERN.test(input.revisionDigest) ||
          !Number.isSafeInteger(input.expectedDecisions) || (input.expectedDecisions as number) < 0 ||
          !['house', 'excluded', 'deferred'].includes(String(input.choice))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectExemplars': {
      const after = requireInput(value.input, ['after'], tentativeId).after;
      if (!(after === null || (isRecord(after) && hasExactKeys(after, ['title', 'bookId']) &&
          isBoundedString(after.title, 180) && isBoundedString(after.bookId, 36) && UUID_PATTERN.test(after.bookId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 归入范例 of one 审稿意见 (Issue #429): the Book, one of the two templates, the exact version seen, and the admissions seen.
    case 'admitReadersReportExemplar': {
      const input = requireInput(value.input, ['bookId', 'template', 'revisionDigest', 'expectedDecisions'], tentativeId);
      if (!validUuid(input.bookId) || (input.template !== 'author' && input.template !== 'editorial') ||
          !isBoundedString(input.revisionDigest, 64) || !HEX_DIGEST_PATTERN.test(input.revisionDigest) ||
          !Number.isSafeInteger(input.expectedDecisions) || (input.expectedDecisions as number) < 0) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'listBooks': {
      const input = requireInputWithOptional(value.input, ['after'], ['filter'], tentativeId);
      const after = input.after;
      if (
        !(after === null || (isRecord(after) && hasExactKeys(after, ['title', 'bookId']) &&
          isBoundedString(after.title, 180) && isBoundedString(after.bookId, 36) && UUID_PATTERN.test(after.bookId)))
      ) throw new ProtocolError(tentativeId);
      // 书库's search (Issue #431, S83; 书系 Issue #63, S28a): one field, or all of them, and the words within their bound.
      if (input.filter !== undefined && !(isRecord(input.filter) && hasExactKeys(input.filter, ['field', 'text']) &&
          (input.filter.field === 'all' || input.filter.field === 'title' || input.filter.field === 'author' || input.filter.field === 'editor' ||
            input.filter.field === 'series') &&
          validPublicationText(input.filter.text, MAX_BOOK_SUMMARY_FILTER_CHARACTERS) && !/[\r\n]/u.test(String(input.filter.text)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 作者 · 责编 · 相关人 (Issue #431, S83): the whole set, each name within its bound, against the version read.
    case 'updateBookPeople': {
      const input = requireInput(value.input, ['bookId', 'expectedVersion', 'authors', 'editors', 'related'], tentativeId);
      const name = (entry: unknown): boolean => validPublicationText(entry, MAX_BOOK_PERSON_NAME_CHARACTERS);
      if (!validUuid(input.bookId) || !isSafeInteger(input.expectedVersion, 0) ||
          !Array.isArray(input.authors) || input.authors.length > MAX_BOOK_AUTHORS || !input.authors.every(name) ||
          !Array.isArray(input.editors) || input.editors.length > MAX_BOOK_EDITORS || !input.editors.every(name) ||
          !Array.isArray(input.related) || input.related.length > MAX_BOOK_RELATED_PEOPLE ||
          !input.related.every((entry) => isRecord(entry) && hasExactKeys(entry, ['roleId', 'name']) &&
            typeof entry.roleId === 'string' && /^[a-z][a-z-]{0,31}$/.test(entry.roleId) && name(entry.name))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 本书编辑简报 (Issue #1872): exactly the five fields, each within its bound, against the version read.
    case 'inspectBookBrief': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId'], tentativeId);
      if (!validUuid(input.bookId) || !(input.reviewRunId === null || validUuid(input.reviewRunId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'updateBookBrief': {
      const input = requireInput(value.input, ['bookId', 'expectedVersion', 'fields'], tentativeId);
      if (!validUuid(input.bookId) || !isSafeInteger(input.expectedVersion, 0) || readBookBriefFields(input.fields) === null) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getRecoveryComparison': {
      const input = requireInput(value.input, ['attentionId'], tentativeId);
      if (!isBoundedString(input.attentionId, 36) || !UUID_PATTERN.test(input.attentionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'viewRecoveryCandidate': {
      const input = requireInput(value.input, ['attentionId', 'expectedAttentionVersion', 'selection', 'target'], tentativeId);
      if (!isBoundedString(input.attentionId, 36) || !UUID_PATTERN.test(input.attentionId) ||
          !isSafeInteger(input.expectedAttentionVersion, 1) || !validRecoverySelection(input.selection) ||
          !validRecoveryWindowTarget(input.target)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'deferRecovery': {
      const input = requireInput(value.input, ['attentionId', 'expectedAttentionVersion'], tentativeId);
      if (!isBoundedString(input.attentionId, 36) || !UUID_PATTERN.test(input.attentionId) ||
          !isSafeInteger(input.expectedAttentionVersion, 1)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'restoreRecovery': {
      const input = requireInput(value.input, ['restorationId', 'attentionId', 'expectedAttentionVersion', 'selection'], tentativeId);
      if (!isBoundedString(input.restorationId, 36) || !UUID_PATTERN.test(input.restorationId) ||
          !isBoundedString(input.attentionId, 36) || !UUID_PATTERN.test(input.attentionId) ||
          !isSafeInteger(input.expectedAttentionVersion, 1) || !validRecoverySelection(input.selection)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'importBundledSampleBook':
    case 'stageSelectedManuscript': {
      const input = requireInput(value.input, ['selectionToken', 'selectedPath'], tentativeId);
      if (
        !isBoundedString(input.selectionToken, 36) ||
        !UUID_PATTERN.test(input.selectionToken) ||
        !isBoundedString(input.selectedPath, 32_767) ||
        !isAbsolute(input.selectedPath)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'returnImportToEditing':
    case 'continueImportDraft':
    case 'abandonImportDraft': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion'], tentativeId);
      if (
        !isBoundedString(input.draftId, 36) ||
        !UUID_PATTERN.test(input.draftId) ||
        !isSafeInteger(input.expectedDraftVersion, 1)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'reselectImportDraft': {
      const input = requireInput(
        value.input,
        ['draftId', 'expectedDraftVersion', 'selectionToken', 'selectedPath'],
        tentativeId,
      );
      if (
        !isBoundedString(input.draftId, 36) ||
        !UUID_PATTERN.test(input.draftId) ||
        !isSafeInteger(input.expectedDraftVersion, 1) ||
        !isBoundedString(input.selectionToken, 36) ||
        !UUID_PATTERN.test(input.selectionToken) ||
        !isBoundedString(input.selectedPath, 32_767) ||
        !isAbsolute(input.selectedPath)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareBookCreation': {
      const input = requireInput(value.input, ['title', 'internalNumber'], tentativeId);
      if (
        !isBoundedString(input.title, 180) ||
        !(input.internalNumber === null || isBoundedString(input.internalNumber, 80))
      ) throw new ProtocolError(tentativeId);
      break;
    }
    case 'commitBookCreation': {
      const input = requireInput(
        value.input,
        ['bookId', 'stableIdentity', 'title', 'internalNumber', 'reviewDigest'],
        tentativeId,
      );
      if (
        !isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) ||
        input.stableIdentity !== `book:${input.bookId}` ||
        !isBoundedString(input.title, 180) ||
        !(input.internalNumber === null || isBoundedString(input.internalNumber, 80)) ||
        !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest)
      ) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getBookOverview': {
      const input = requireInput(value.input, ['bookId', 'historyCursor'], tentativeId);
      const cursor = input.historyCursor;
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) ||
        !(cursor === null || (isRecord(cursor) &&
          hasExactKeys(cursor, ['occurredAt', 'kindRank', 'stableId', 'direction']) &&
          isBoundedString(cursor.occurredAt, 64) && isSafeInteger(cursor.kindRank, 1) && cursor.kindRank <= 3 &&
          isBoundedString(cursor.stableId, 36) && UUID_PATTERN.test(cursor.stableId) &&
          (cursor.direction === 'forward' || cursor.direction === 'backward')))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectEditorialWorkspaceProfile':
    case 'installEditorialWorkspaceProfile':
    case 'enableEditorialWorkspaceProfile':
    case 'inspectTaskAuthorization': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // The Task Drawer (Issue #418): one of the three kinds, and the Task — a Review Run is always named;
    // the other two may ask for the Book's current Task with `null`.
    case 'inspectTaskPlan': {
      const input = requireInput(value.input, ['bookId', 'kind', 'ref'], tentativeId);
      if (!validUuid(input.bookId) || !TASK_PLAN_KINDS.includes(input.kind as TaskPlanKind) ||
          !(input.ref === null ? input.kind !== 'review-run' : validUuid(input.ref))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 保留为缺口 (Issue #757): the plan it was read on, never the fixed task's, and the digest of the list read there.
    case 'resolveUnconfirmedOutcomes': {
      const input = requireInput(value.input, ['bookId', 'kind', 'ref', 'digest'], tentativeId);
      if (!validUuid(input.bookId) || !TASK_PLAN_KINDS.includes(input.kind as TaskPlanKind) || input.kind === 'fixed-task' ||
          !(input.ref === null ? input.kind !== 'review-run' : validUuid(input.ref)) ||
          !isBoundedString(input.digest, 64) || !/^[0-9a-f]{64}$/u.test(input.digest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'getTaskPlanPage': {
      const input = requireInput(value.input, ['bookId', 'kind', 'ref', 'path', 'afterOrdinal', 'digest'], tentativeId);
      if (!validUuid(input.bookId) || !(TASK_PLAN_KINDS.includes(input.kind as TaskPlanKind) || input.kind === 'task-intent-drafts' || input.kind === 'book-tasks') ||
          !(validUuid(input.ref) || input.ref === null && (input.kind === 'task-intent-drafts' && input.path === 'drafts' || input.kind === 'review-run' && input.path === 'scopeOptions.chapters.chapters' || input.kind === 'book-tasks' && /^groups\.[0-2]\.items$/u.test(String(input.path)))) ||
          !isBoundedString(input.path, 160) || !isSafeInteger(input.afterOrdinal, 0) ||
          !isBoundedString(input.digest, 64) || !HEX_DIGEST_PATTERN.test(input.digest)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getBaselineAnalysisPage': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId', 'revisionId', 'path', 'afterOrdinal'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.taskIntentId) || !(input.revisionId === null || validUuid(input.revisionId)) ||
        !isBoundedString(input.path, 160) || !isSafeInteger(input.afterOrdinal, 0)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getCoverageManifestUnits':
    case 'getAnalysisRunReportRows': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId', 'afterOrdinal'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.taskIntentId) || !isSafeInteger(input.afterOrdinal, 0)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getAnalysisRevisionUnits':
    case 'getAnalysisRevisionOverview': {
      const cursor = value.op === 'getAnalysisRevisionUnits' ? 'afterOrdinal' : 'afterIndex';
      const input = requireInput(value.input, ['bookId', 'revisionId', cursor], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.revisionId) || !isSafeInteger(input[cursor], 0)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getBaselineAnalysisRangePlan': {
      const input = requireInput(value.input, ['bookId', 'unitOrdinal'], tentativeId);
      if (!validUuid(input.bookId) || !isSafeInteger(input.unitOrdinal, 1)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectBaselineAnalysis': {
      const input = requireInput(value.input, ['bookId', 'revisionId'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) ||
          !(input.revisionId === null || (isBoundedString(input.revisionId, 36) && UUID_PATTERN.test(input.revisionId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectBookFindings': {
      const input = requireInputWithOptional(value.input, ['bookId'], ['offset', 'since', 'filters', 'whole'], tentativeId);
      if (!validUuid(input.bookId) || input.offset !== undefined && !isSafeInteger(input.offset, 0) ||
          input.since !== undefined && !(typeof input.since === 'string' && /^[a-f0-9]{64}$/u.test(input.since)) ||
          input.whole !== undefined && typeof input.whole !== 'boolean' ||
          input.filters !== undefined && !validBookFindingsFilters(input.filters)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectParagraphAnalysis': {
      const input = requireInput(value.input, ['bookId', 'manuscriptId', 'blockId', 'radius'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.manuscriptId) || !isBoundedString(input.blockId, 28) ||
          !MARK_BLOCK_PATTERN.test(input.blockId) || !isSafeInteger(input.radius, 0) || input.radius > 4) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectForegroundExecutionBoundary': {
      const input = requireInput(value.input, ['bookId', 'runRecordId'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) ||
          !isBoundedString(input.runRecordId, 36) || !UUID_PATTERN.test(input.runRecordId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareTaskAuthorization': {
      const input = requireInput(value.input, ['bookId', 'goal'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) || input.goal !== J03_TASK_GOAL) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareBaselineAnalysis': {
      // The goal is one of the four fixed mode goals; `update` is null exactly for the first baseline,
      // names the mode whose goal was sent, and carries a block range exactly for `重新分析所选范围`;
      // `reconfirm` is the explicit `重新确认计划` of a prepared Task's pending Plan Revision; `redoOf`, when present, the
      // cancelled Run a 改计划重做 redoes (Issue #422, S76c).
      const input = requireInputWithOptional(value.input, ['bookId', 'goal', 'update', 'reconfirm'], ['redoOf'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) || typeof input.reconfirm !== 'boolean' ||
          !optionalOrNull(input, 'redoOf', validUuid)) {
        throw new ProtocolError(tentativeId);
      }
      const update = input.update;
      // 重新确认计划 of a Task promoted from a Task Intent Draft names the draft's sentence (Issue #423, slice 7a): bounded here,
      // and checked by the ledger against the Task it reconfirms.
      const draftGoal = input.reconfirm === true && isBoundedString(input.goal, MAX_TASK_INTENT_GOAL_LENGTH) && input.goal.trim() === input.goal && input.goal.length > 0;
      if (update === null) {
        if (input.goal !== BASELINE_ANALYSIS_MODE_GOALS['first-baseline'] && !draftGoal) throw new ProtocolError(tentativeId);
        break;
      }
      if (!isRecord(update) || !(hasExactKeys(update, ['mode', 'selectedRange']) || hasExactKeys(update, ['mode', 'selectedRange', 'selectedBlocks'])) ||
          !BASELINE_ANALYSIS_UPDATE_MODES.includes(update.mode as BaselineAnalysisUpdateMode) ||
          (input.goal !== BASELINE_ANALYSIS_MODE_GOALS[update.mode as BaselineAnalysisUpdateMode] && !draftGoal)) {
        throw new ProtocolError(tentativeId);
      }
      const range = update.selectedRange;
      const validRange = isRecord(range) && hasExactKeys(range, ['startPosition', 'endPosition']) &&
        isSafeInteger(range.startPosition, 1) && isSafeInteger(range.endPosition, 1) && range.endPosition >= range.startPosition;
      // 重新分析这段 names its paragraphs by block identity instead of a range (Issue #423 review, P3-3); never both.
      const blocks = update.selectedBlocks ?? null;
      const validBlocks = isRecord(blocks) && hasExactKeys(blocks, ['fromBlockId', 'toBlockId']) &&
        isBoundedString(blocks.fromBlockId, 28) && MARK_BLOCK_PATTERN.test(blocks.fromBlockId) &&
        isBoundedString(blocks.toBlockId, 28) && MARK_BLOCK_PATTERN.test(blocks.toBlockId);
      if (blocks !== null && (!validBlocks || update.mode !== 'reanalyze-range' || range !== null)) throw new ProtocolError(tentativeId);
      if ((update.mode === 'reanalyze-range') !== (validRange || validBlocks) || (update.mode !== 'reanalyze-range' && range !== null)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'authorizeTaskAuthorization':
    case 'authorizeBaselineAnalysis':
    case 'startBaselineAnalysisWhenOnline':
    case 'setDefaultExecutionRule': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId', 'planEnvelopeDigest'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) ||
          !isBoundedString(input.taskIntentId, 36) || !UUID_PATTERN.test(input.taskIntentId) ||
          !isBoundedString(input.planEnvelopeDigest, 64) || !HEX_DIGEST_PATTERN.test(input.planEnvelopeDigest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 更新计划 (Issue #419): the Task, the version the editor read, and the full set of what the plan leaves out — a few
    // short identities, each once; the ledger decides which of them the plan can leave out.
    case 'editTaskPlan':
    case 'editBaselineAnalysisPlan': {
      // `askFirstAdaptations` (Issue #422, S76d) and `runBudgetCeiling` (Issue #51, S16a) are optional: a frame without
      // them still means what it meant. A ceiling is a whole count of tokens, or `null` for none.
      const shared = value.op === 'editTaskPlan';
      const input = requireInputWithOptional(value.input, ['bookId', ...(shared ? ['kind', 'ref'] : ['taskIntentId']), 'planEnvelopeDigest', 'removedSteps', 'disallowedAdaptations'],
        ['askFirstAdaptations', 'runBudgetCeiling', ...(shared ? ['evidenceAssuranceLevel'] : [])], tentativeId);
      const ceiling = (candidate: unknown): boolean => isRecord(candidate) && hasExactKeys(candidate, ['kind', 'maxTotalTokens']) &&
        candidate.kind === 'tokens' && isSafeInteger(candidate.maxTotalTokens, 1) && candidate.maxTotalTokens <= 999_999_999_999;
      const identities = (list: unknown): boolean => Array.isArray(list) && list.length <= 8 &&
        list.every((entry) => isBoundedString(entry, 64) && /^[a-z][a-z-]*$/u.test(entry)) && new Set(list).size === list.length;
      if (!validUuid(input.bookId) || (shared ? !START_WHEN_ONLINE_TASK_KINDS.includes(input.kind as never) || !validUuid(input.ref) : !validUuid(input.taskIntentId)) ||
          !isBoundedString(input.planEnvelopeDigest, 64) || !HEX_DIGEST_PATTERN.test(input.planEnvelopeDigest) ||
          !identities(input.removedSteps) || !identities(input.disallowedAdaptations) ||
          (Object.hasOwn(input, 'askFirstAdaptations') && !identities(input.askFirstAdaptations)) ||
          !optionalOrNull(input, 'runBudgetCeiling', ceiling) ||
          // The factual-review Task's Evidence Assurance Level (Issue #901): one of the three, or left out.
          (Object.hasOwn(input, 'evidenceAssuranceLevel') && !['quick', 'standard', 'strict'].includes(input.evidenceAssuranceLevel as string))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'controlTaskRun': {
      const input = requireInputWithOptional(value.input, ['bookId', 'kind', 'ref', 'action'], ['cancellation'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.ref) ||
          !(START_WHEN_ONLINE_TASK_KINDS.includes(input.kind as never) || (input.kind === 'baseline-analysis' && input.cancellation !== undefined)) ||
          !['pause', 'resume', 'cancel'].includes(input.action as string)) throw new ProtocolError(tentativeId);
      if (input.cancellation !== undefined) {
        const choice = requireInput(input.cancellation, ['runRecordId', 'partial'], tentativeId);
        if (input.action !== 'cancel' || !validUuid(choice.runRecordId) || (choice.partial !== 'keep' && choice.partial !== 'discard')) throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'redoTaskPlan': {
      const input = requireInput(value.input, ['bookId', 'kind', 'ref'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.ref) || !START_WHEN_ONLINE_TASK_KINDS.includes(input.kind as never)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'quickStartReviewRun': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId', 'planEnvelopeDigest', 'ruleVersionId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId) || !validUuid(input.ruleVersionId) ||
          !isBoundedString(input.planEnvelopeDigest, 64) || !HEX_DIGEST_PATTERN.test(input.planEnvelopeDigest)) throw new ProtocolError(tentativeId);
      break;
    }
    // 提交回答 (Issue #422, S76d): the question and the Task it belongs to, the one option chosen, and a note or none.
    case 'answerBaselineAnalysisClarification': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId', 'requestId', 'optionId', 'note'], tentativeId);
      // A safe-retry answer keeps S76d's exact note bound; a model question's note is counted in graphemes (Issue #865).
      const product = input.optionId === 'retry' || input.optionId === 'record-gap';
      const model = input.optionId === 'free-text' || input.optionId === 'no-answer' ||
        (typeof input.optionId === 'string' && /^model-option-[0-3]$/u.test(input.optionId));
      if (!validUuid(input.bookId) || !validUuid(input.taskIntentId) || !validUuid(input.requestId) || !(product || model) ||
          !(input.note === null || (product ? isBoundedString(input.note, 500)
            : typeof input.note === 'string' && input.note.isWellFormed() && clarificationGraphemes(input.note) <= 500))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 快速开始 (Issue #421): the Task just prepared, its exact plan, and the rule version the editor started under — of the
    // baseline's updates, or (Issue #432, S84b) of a writing Task.
    case 'quickStartBaselineAnalysis':
    case 'quickStartWritingTask': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId', 'planEnvelopeDigest', 'ruleVersionId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.taskIntentId) || !validUuid(input.ruleVersionId) ||
          !isBoundedString(input.planEnvelopeDigest, 64) || !HEX_DIGEST_PATTERN.test(input.planEnvelopeDigest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectStandardTables':
    case 'inspectStandardTable':
    case 'previewStandardTableImport':
    case 'commitStandardTableImport':
    case 'saveStandardTable':
    case 'setStandardTableEnabled':
    case 'deleteStandardTable':
    case 'restorePreinstalledStandardTables':
      if (!standardTableInputs[value.op as keyof typeof standardTableInputs].safeParse(value.input).success) throw new ProtocolError(tentativeId);
      break;
    case 'skillLibrary':
      if (!skillLibraryInput.safeParse(value.input).success) throw new ProtocolError(tentativeId);
      break;
    case 'inspectReviewGuidelines': {
      const input = requireInputWithOptional(value.input, [], ['page'], tentativeId);
      if (Object.hasOwn(input, 'page')) {
        const page = requireInputWithOptional(input.page, ['documentId'], ['versionsBefore', 'clausePage', 'mergedVersionsBefore', 'mergedClause'], tentativeId);
        if (!isBoundedString(page.documentId, 64) || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/u.test(page.documentId) ||
            !optionalOrNull(page, 'versionsBefore', (cursor) => isSafeInteger(cursor, 2)) ||
            (Object.hasOwn(page, 'clausePage') && !isSafeInteger(page.clausePage))) throw new ProtocolError(tentativeId);
        const cursor = page.mergedVersionsBefore;
        if (cursor !== undefined && cursor !== null && (!isRecord(cursor) || !hasExactKeys(cursor, ['ordinal', 'digest']) ||
            !isSafeInteger(cursor.ordinal, 1) || typeof cursor.digest !== 'string' || !HEX_DIGEST_PATTERN.test(cursor.digest))) throw new ProtocolError(tentativeId);
        const clause = page.mergedClause;
        if (clause !== undefined && (!isRecord(clause) || !hasExactKeys(clause, ['digest', 'page']) ||
            !isSafeInteger(clause.page) || typeof clause.digest !== 'string' || !HEX_DIGEST_PATTERN.test(clause.digest))) throw new ProtocolError(tentativeId);
      }
      break;
    }
    // The picker path starts a preview; an exact preview ID reads another bounded clause page.
    case 'previewReviewGuidelineVersion': {
      const input = requireInputWithOptional(value.input, ['documentId'], ['path', 'previewId', 'clausePage', 'formatConfirmed'], tentativeId);
      if (input.formatConfirmed !== undefined && (input.formatConfirmed !== true || Object.hasOwn(input, 'previewId'))) throw new ProtocolError(tentativeId);
      const validSource = Object.hasOwn(input, 'previewId')
        ? !Object.hasOwn(input, 'path') && validUuid(input.previewId) &&
          (!Object.hasOwn(input, 'clausePage') || isSafeInteger(input.clausePage))
        : !Object.hasOwn(input, 'clausePage') && isBoundedString(input.path, 32_767) && isAbsolute(input.path);
      if (!isBoundedString(input.documentId, 64) || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/u.test(input.documentId) || !validSource) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'importReviewGuidelineVersion': {
      const input = requireInput(value.input, ['previewId'], tentativeId);
      if (!validUuid(input.previewId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 知识库 › 资料库 (Issue #427, S79c) names no Book: only where its page starts, after one item, newest first.
    case 'inspectLibraryMaterials': {
      const after = requireInput(value.input, ['after'], tentativeId).after;
      if (!(after === null || (isRecord(after) && hasExactKeys(after, ['recordedAt', 'materialId']) &&
          isBoundedString(after.recordedAt, 40) && LIBRARY_CURSOR_INSTANT.test(after.recordedAt) && validUuid(after.materialId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // One 资料库 item, by its identity.
    case 'inspectLibraryMaterial': {
      const input = requireInput(value.input, ['materialId'], tentativeId);
      if (!validUuid(input.materialId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'readLibraryDecisionReason': {
      const input = requireInput(value.input, ['materialId', 'ordinal', 'offset'], tentativeId);
      if (!validUuid(input.materialId) || !isSafeInteger(input.ordinal, 1) || !isSafeInteger(input.offset, 0) ||
          Number(input.offset) % LIBRARY_REASON_PAGE_UNITS !== 0) throw new ProtocolError(tentativeId);
      break;
    }
    // 查看分段 (Issue #428, S80a): one item, and the paragraph its page starts at.
    case 'searchReferableMaterials': {
      const input = requireInput(value.input, ['bookId', 'query', 'k'], tentativeId);
      if (!validUuid(input.bookId) || typeof input.query !== 'string' || !input.query.isWellFormed() || input.query.trim().length < 1 || input.query.length > 1_000 ||
          !isSafeInteger(input.k, 1) || input.k > 8) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectLibraryMaterialSegments': {
      const input = requireInput(value.input, ['materialId', 'from'], tentativeId);
      if (!validUuid(input.materialId) || !isSafeInteger(input.from, 1)) throw new ProtocolError(tentativeId);
      break;
    }
    // 生成来源译文 (Issue #892): one item.
    case 'requestMaterialTranslation': {
      const input = requireInput(value.input, ['materialId'], tentativeId);
      if (!validUuid(input.materialId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 相似段落检索 (Issue #892): one item, the editor's text within the lexical ranker's bound, and how many candidates (R5-F2c).
    case 'queryMaterialVectors': {
      const input = requireInput(value.input, ['materialId', 'text', 'k'], tentativeId);
      if (!validUuid(input.materialId) || !isBoundedString(input.text, MAX_MATERIAL_VECTOR_QUERY_CODE_UNITS) ||
          !isSafeInteger(input.k, 1) || Number(input.k) > MAX_MATERIAL_VECTOR_CANDIDATES) throw new ProtocolError(tentativeId);
      break;
    }
    // 放入资料… (Issue #427, S79c): the absolute path main's picker returned.
    case 'previewLibraryMaterial': {
      const input = requireInput(value.input, ['path'], tentativeId);
      if (!isBoundedString(input.path, 32_767) || !isAbsolute(input.path)) throw new ProtocolError(tentativeId);
      break;
    }
    // 放入资料库: the preview, and the title and kind the editor gave it; the store holds the title to its bounds.
    case 'addLibraryMaterial': {
      const input = requireInputWithOptional(value.input, ['previewId', 'title', 'kind'], ['bookId'], tentativeId);
      if (!validUuid(input.previewId) || !(input.bookId === undefined || input.bookId === null || validUuid(input.bookId)) || !isBoundedString(input.title, 2_000) || !LIBRARY_MATERIAL_KINDS.includes(input.kind as LibraryMaterialKind)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 来源与证据 (Issue #425, S70): the Book, the rowid cursor of the page, and the staleness threshold in days.
    case 'inspectResearchEvidence': {
      const input = requireInputWithOptional(value.input, ['bookId', 'after', 'staleAfterDays'], ['taskIntentId', 'reviewFindingId'], tentativeId);
      if (!validUuid(input.bookId) || !(input.after === null || isSafeInteger(input.after, 1)) ||
          !(input.taskIntentId === undefined || validUuid(input.taskIntentId)) ||
          !(input.reviewFindingId === undefined || (input.taskIntentId !== undefined && typeof input.reviewFindingId === 'string' && /^rvf_[0-9a-f]{24}$/u.test(input.reviewFindingId))) ||
          !(input.staleAfterDays === null || (isSafeInteger(input.staleAfterDays, 1) && Number(input.staleAfterDays) <= 3650))) throw new ProtocolError(tentativeId);
      break;
    }
    // Factual verification (Issue #901): a lens page with its filters; a result and a source cursor; a decision on one result
    // version; a draft; and a save with the chosen variant or the editor's own words and the included ranges.
    case 'inspectFactualVerification': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId', 'after', 'chapterBlockId', 'outcome', 'severity', 'sourceCondition', 'actionNeed'], tentativeId);
      if (!validUuid(input.bookId) || !(input.reviewRunId === null || validUuid(input.reviewRunId)) || !(input.after === null || isSafeInteger(input.after, 1)) ||
          !(input.chapterBlockId === null || isBoundedString(input.chapterBlockId, 64)) ||
          !(input.outcome === null || FACTUAL_VERIFICATION_OUTCOMES.includes(input.outcome as never)) ||
          !(input.severity === null || ['A', 'B', 'C'].includes(input.severity as string)) ||
          !(input.sourceCondition === null || ['no-source', 'candidates-only', 'checked', 'conflicting'].includes(input.sourceCondition as string)) ||
          !(input.actionNeed === null || ['review', 'correction', 'none'].includes(input.actionNeed as string))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectEvidenceWorkspace': {
      const input = requireInput(value.input, ['bookId', 'resultId', 'sourcesAfter'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.resultId) || !(input.sourcesAfter === null || isSafeInteger(input.sourcesAfter, 0))) throw new ProtocolError(tentativeId);
      break;
    }
    // 在浏览器中打开 (Issue #1641): exactly one identity form — a result's source card, a retained source, or a page a sealed Run
    // Report lists (Issue #1771) — and nothing else.
    case 'inspectSourceAddress': {
      if (isRecord(value.input) && Object.hasOwn(value.input, 'reportDigest')) {
        if (readNativePageIdentity(value.input) === null) throw new ProtocolError(tentativeId);
        break;
      }
      const byEvidence = isRecord(value.input) && Object.hasOwn(value.input, 'evidenceId');
      const input = requireInput(value.input, byEvidence ? ['bookId', 'evidenceId'] : ['bookId', 'resultId', 'cardId'], tentativeId);
      if (!validUuid(input.bookId) || !(byEvidence ? validUuid(input.evidenceId)
        : validUuid(input.resultId) && typeof input.cardId === 'string' && /^src_[0-9a-f]{20}$/u.test(input.cardId))) throw new ProtocolError(tentativeId);
      break;
    }
    // Google's Search Suggestions of one sealed step (Issue #1771), for the main process alone.
    case 'inspectSearchSuggestions': {
      if (readSearchSuggestionsIdentity(value.input) === null) throw new ProtocolError(tentativeId);
      break;
    }
    case 'recordVerificationReviewDecision': {
      const input = requireInputWithOptional(value.input, ['bookId', 'resultId', 'resultVersion', 'disposition', 'ownWords', 'reason'], ['excludedSourceRefs'], tentativeId);
      if (input.excludedSourceRefs !== undefined && (input.disposition !== 'request-evidence' || !Array.isArray(input.excludedSourceRefs) ||
        input.excludedSourceRefs.length < 1 || input.excludedSourceRefs.length > 8 || !input.excludedSourceRefs.every((ref) => isBoundedString(ref, 2048) && ref.startsWith('https://')))) throw new ProtocolError(tentativeId);
      const reason = input.reason;
      if (!validUuid(input.bookId) || !validUuid(input.resultId) || !isSafeInteger(input.resultVersion, 1) ||
          !VERIFICATION_REVIEW_DISPOSITIONS.includes(input.disposition as never) || !(input.ownWords === null || isBoundedString(input.ownWords, 2_000)) ||
          !(reason === null || (isRecord(reason) && hasExactKeys(reason, ['state', 'text', 'suggestion']) && ['selected', 'corrected', 'replaced'].includes(reason.state as string) &&
            isBoundedString(reason.text, 2_000) && (reason.suggestion === null || isBoundedString(reason.suggestion, 2_000))))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareCorrectionProposal': {
      const input = requireInput(value.input, ['bookId', 'resultId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.resultId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveCorrectionProposal': {
      const input = requireInput(value.input, ['bookId', 'resultId', 'resultVersion', 'variantId', 'text', 'rationale', 'rangeIds'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.resultId) || !isSafeInteger(input.resultVersion, 1) ||
          !(input.variantId === null || ['v1', 'v2', 'v3'].includes(input.variantId as string)) || !isBoundedString(input.text, 2_000) ||
          !(typeof input.rationale === 'string' && input.rationale.length <= 2_000) || !Array.isArray(input.rangeIds) || input.rangeIds.length < 1 ||
          input.rangeIds.length > 64 || !input.rangeIds.every((rangeId) => typeof rangeId === 'string' && /^rng_[0-9a-f]{24}$/u.test(rangeId))) throw new ProtocolError(tentativeId);
      break;
    }
    // 保存为来源材料 (Issue #425, S70): the Book, one retained source, and the title the editor gave it or none.
    case 'saveEvidenceAsMaterial': {
      const input = requireInput(value.input, ['bookId', 'evidenceId', 'title'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.evidenceId) || !(input.title === null || isBoundedString(input.title, 2_000))) throw new ProtocolError(tentativeId);
      break;
    }
    // ②C 评估 (Issue #429, S81a): the route's Book, and a version by its identity or the latest.
    case 'inspectEvaluation': {
      const input = requireInputWithOptional(value.input, ['bookId', 'recordId'], ['recordsBefore'], tentativeId);
      if (!validUuid(input.bookId) || !(input.recordId === null || validUuid(input.recordId)) ||
          !optionalOrNull(input, 'recordsBefore', (before) => isSafeInteger(before, 2))) throw new ProtocolError(tentativeId);
      break;
    }
    // 开始评估 or 重新评估, alone or from AI7's latest 初评 (Issue #429, S81b1), saying whether a damaged latest version is skipped
    // (Issue #726): the main process always names `skipDamaged`, so the frame requires it.
    case 'startEvaluation': {
      const input = requireInput(value.input, ['bookId', 'fromInitial', 'skipDamaged'], tentativeId);
      if (!validUuid(input.bookId) || typeof input.fromInitial !== 'boolean' || typeof input.skipDamaged !== 'boolean') throw new ProtocolError(tentativeId);
      break;
    }
    // 准备 AI7 初评: the route's Book; the mode is the service's to decide from the Book's 初评 so far.
    case 'prepareInitialEvaluation': {
      const input = requireInputWithOptional(value.input, ['bookId'], ['materialIds', 'seriesId'], tentativeId);
      if (!optionalOrNull(input, 'seriesId', validUuid)) throw new ProtocolError(tentativeId);
      if (!validUuid(input.bookId) || !(input.materialIds === undefined || (Array.isArray(input.materialIds) && input.materialIds.length <= MAX_WRITING_MATERIALS && input.materialIds.every(validUuid)))) throw new ProtocolError(tentativeId);
      break;
    }
    // 起草审稿意见 (Issue #429, S81c): the route's Book and one of the two templates; the 定稿 version is the service's to find.
    case 'prepareReadersReport': {
      const input = requireInputWithOptional(value.input, ['bookId', 'template'], ['materialIds'], tentativeId);
      if (!validUuid(input.bookId) || (input.template !== 'author' && input.template !== 'editorial') || !(input.materialIds === undefined || (Array.isArray(input.materialIds) && input.materialIds.length <= MAX_WRITING_MATERIALS && input.materialIds.every(validUuid)))) throw new ProtocolError(tentativeId);
      break;
    }
    // 打开草稿: one drafted result of the route's Book's 审稿意见.
    case 'createReadersReportDraft': {
      const input = requireInput(value.input, ['bookId', 'revisionId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.revisionId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 按我的评分重写评语 (Issue #429, S81b2): one version of the route's Book; its saved entry is the service's to read.
    case 'prepareEvaluationRewrite': {
      const input = requireInput(value.input, ['bookId', 'recordId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.recordId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 采用 or 放弃: one rewritten result of the route's Book, and the editor's decision.
    case 'decideEvaluationRewrite': {
      const input = requireInput(value.input, ['bookId', 'revisionId', 'decision'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.revisionId) || (input.decision !== 'accept' && input.decision !== 'discard')) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 新建文档 · 写作任务 (Issue #432, S84a): the route's Book.
    case 'inspectWritingTask': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (!validUuid(input.bookId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 先看计划 of a writing Task: the route's Book, a house type by its identity, and the editor's words, each a bounded string
    // the store holds to its own bounds; the reference set is the service's to read, but for the 资料库 items the editor ticked
    // under 允许参考 (Issue #428): optional, each an identity, at most as many as the store takes (the frame refuses a longer list outright; the store refuses repeats with words).
    case 'prepareWritingTask': {
      const input = requireInputWithOptional(value.input, ['bookId', 'typeId', 'audience', 'channel', 'requirements'], ['materialIds'], tentativeId);
      if (!validUuid(input.bookId) || !isBoundedString(input.typeId, 64) || !isBoundedString(input.audience, 1_000, true) ||
          !isBoundedString(input.channel, 1_000, true) || !(input.requirements === null || isBoundedString(input.requirements, 4_000)) ||
          !(input.materialIds === undefined || (Array.isArray(input.materialIds) && input.materialIds.length <= MAX_WRITING_MATERIALS && input.materialIds.every(validUuid)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 打开草稿: one drafted result of the route's Book's writing Task.
    case 'createWritingDraft': {
      const input = requireInputWithOptional(value.input, ['bookId', 'revisionId'], ['title'], tentativeId);
      if ((input.title !== undefined && publicationText(input.title, 80) === null) || !validUuid(input.bookId) || !validUuid(input.revisionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'authorizeWritingTask':
    case 'authorizeEvaluationRewrite':
    case 'authorizeReadersReport':
    case 'authorizeInitialEvaluation': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId', 'planEnvelopeDigest'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.taskIntentId) || !isBoundedString(input.planEnvelopeDigest, 64) ||
          !/^[0-9a-f]{64}$/u.test(input.planEnvelopeDigest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 保存评估 or 定稿: the version, how many entries the editor saw, and content of the closed shape; the store holds it to the
    // profile the version snapshotted.
    case 'saveEvaluation': {
      const input = requireInput(value.input, ['bookId', 'recordId', 'expectedEntries', 'content', 'finalize'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.recordId) || !isSafeInteger(input.expectedEntries, 1) || typeof input.finalize !== 'boolean' ||
          !validEvaluationContent(input.content)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // ②A 分析反馈 (Issue #94, S38): the route's Book and one of its Result Set Revisions.
    case 'inspectAnalysisFeedback': {
      const input = requireInput(value.input, ['bookId', 'revisionId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.revisionId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 记录反馈: the item by its place and digest, the latest judgment the editor saw, and the judgment of the closed shape;
    // whether the reason is one offered for it is the store's.
    case 'recordAnalysisFeedback': {
      const input = requireInput(value.input, ['bookId', 'revisionId', 'itemKey', 'itemDigest', 'expectedLatestSignalId', 'judgment', 'reason', 'correction'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.revisionId) || !isBoundedString(input.itemKey, 64) ||
          !/^(?:synopsis|(?:entities|events|relationships|settings)\/\d{1,5})$/u.test(input.itemKey) ||
          !isBoundedString(input.itemDigest, 64) || !HEX_DIGEST_PATTERN.test(input.itemDigest) ||
          !(input.expectedLatestSignalId === null || validUuid(input.expectedLatestSignalId)) ||
          (input.judgment !== 'accurate' && input.judgment !== 'inaccurate' && input.judgment !== 'incomplete') ||
          !validFeedbackReason(input.reason) || !(input.correction === null || isBoundedString(input.correction, 4_000, true))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectDatabaseExports':
    case 'inspectScheduledBackups':
    // 导入数据库 (Issue #434, S86c): the replacement waiting and those recorded; it names nothing.
    case 'inspectDatabaseReplacements':
      requireInput(value.input, [], tentativeId);
      break;
    // 用量 (Issue #936, S11c): one of the closed ranges and one of the closed groupings.
    case 'inspectUsage': {
      const input = requireInputWithOptional(value.input, ['range', 'groupBy'], ['runOffset', 'runRecordId', 'asOf'], tentativeId);
      const validAsOf = !('asOf' in input) || (typeof input.asOf === 'string' && input.asOf.length === 24 &&
        Number.isFinite(Date.parse(input.asOf)) && new Date(input.asOf).toISOString() === input.asOf);
      if (!(USAGE_RANGES as readonly unknown[]).includes(input.range) || !(USAGE_GROUPINGS as readonly unknown[]).includes(input.groupBy) ||
          ('runOffset' in input && !isSafeInteger(input.runOffset, 0)) ||
          ('runRecordId' in input && !validUuid(input.runRecordId)) || !validAsOf) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 导入数据库…: the package, only ever the main process's, from the system Open dialog.
    case 'inspectDatabaseImport': {
      const input = requireInput(value.input, ['source'], tentativeId);
      if (!isBoundedString(input.source, MAX_EXPORT_DESTINATION_CODE_UNITS) || !isAbsolute(input.source)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 替换本机全部数据, and 只导入其中的图书 (Issue #434, S86d): the one preview each takes the package of.
    case 'prepareDatabaseReplacement':
    case 'prepareDatabaseMerge': {
      const input = requireInput(value.input, ['previewId'], tentativeId);
      if (!validUuid(input.previewId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 取消替换 and 回退到替换前的数据: the one replacement each names.
    case 'cancelDatabaseReplacement':
    case 'rollBackDatabaseReplacement': {
      const input = requireInput(value.input, ['replacementId'], tentativeId);
      if (!validUuid(input.replacementId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectDataVersion':
      requireInput(value.input, [], tentativeId);
      break;
    case 'setScheduledBackup': {
      const input = requireInput(value.input, ['enabled', 'expectedOrdinal'], tentativeId);
      if (typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.expectedOrdinal) || (input.expectedOrdinal as number) < 0) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareDatabaseExport': {
      const input = requireInput(value.input, ['destination'], tentativeId);
      if (!isBoundedString(input.destination, MAX_EXPORT_DESTINATION_CODE_UNITS) || !isAbsolute(input.destination)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'approveDatabaseExport': {
      const input = requireInput(value.input, ['preparationId'], tentativeId);
      if (!validUuid(input.preparationId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'cancelDatabaseExport': {
      const input = requireInput(value.input, ['activityId'], tentativeId);
      if (!validUuid(input.activityId)) throw new ProtocolError(tentativeId);
      break;
    }
    // Filter before the bounded history page, with one exclusive cursor.
    case 'inspectFeedbackHistory': {
      const input = requireInputWithOptional(value.input, [], ['bookId', 'origin', 'author', 'editor', 'signal', 'recordedFrom', 'recordedBefore', 'dimension', 'after'], tentativeId);
      const instant = (candidate: unknown): boolean => typeof candidate === 'string' && CURSOR_INSTANT.test(candidate) &&
        Number.isFinite(Date.parse(candidate)) && new Date(candidate).toISOString() === candidate;
      if (!optionalOrNull(input, 'bookId', validUuid) ||
          !optionalOrNull(input, 'origin', (origin) => origin === 'proposal-decision' || origin === 'analysis-feedback' || origin === 'review-disposition') ||
          !optionalOrNull(input, 'author', (name) => isBoundedString(name, 200)) ||
          !optionalOrNull(input, 'editor', (name) => isBoundedString(name, 200)) ||
          !optionalOrNull(input, 'recordedFrom', instant) ||
          !optionalOrNull(input, 'recordedBefore', instant) ||
          !optionalOrNull(input, 'dimension', (label) => isBoundedString(label, 200)) ||
          !optionalOrNull(input, 'signal', (signal) => FEEDBACK_HISTORY_SIGNALS.some((known) => known === signal)) ||
          (typeof input.recordedFrom === 'string' && typeof input.recordedBefore === 'string' && input.recordedFrom >= input.recordedBefore) ||
          !optionalOrNull(input, 'after', (after) => isRecord(after) && hasExactKeys(after, ['recordedAt', 'entryId']) &&
            isBoundedString(after.recordedAt, 40) && CURSOR_INSTANT.test(after.recordedAt) && validLearningMaterialKey(after.entryId))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectEvaluationCalibration': {
      const input = requireInput(value.input, ['after', 'focusBookId'], tentativeId);
      const after = input.after;
      if (!(input.focusBookId === null || validUuid(input.focusBookId)) ||
          !(after === null || (isRecord(after) && hasExactKeys(after, ['title', 'bookId']) && isBoundedString(after.title, 300) && validUuid(after.bookId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 录入定价与首印: the Book, how many entries the editor saw, and two whole positive numbers, the price in 分.
    case 'recordPublicationActuals': {
      const input = requireInput(value.input, ['bookId', 'publicationVersionId', 'expectedEntries', 'priceFen', 'firstPrint'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.publicationVersionId) || !Number.isSafeInteger(input.expectedEntries) || (input.expectedEntries as number) < 0 ||
          !Number.isSafeInteger(input.priceFen) || (input.priceFen as number) < 1 ||
          !Number.isSafeInteger(input.firstPrint) || (input.firstPrint as number) < 1) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // The house's two switches, and how many changes of them the editor saw.
    case 'setEvaluationPreferences': {
      const input = requireInput(value.input, ['expectedEntries', 'predictionEnabled', 'calibrationEnabled'], tentativeId);
      if (!Number.isSafeInteger(input.expectedEntries) || (input.expectedEntries as number) < 0 ||
          typeof input.predictionEnabled !== 'boolean' || typeof input.calibrationEnabled !== 'boolean') {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 书系 (Issue #63, S28a): the list names nothing; 新建书系 names two texts the service reads; a Series, a membership change
    // and its preview name their Series, Book and kind, and the commit the digest of the preview the editor saw.
    // A page of 书系 starts after one Series, by name (Issue #63 review).
    case 'inspectSeriesList': {
      const input = requireInput(value.input, ['after'], tentativeId);
      const after = input.after;
      if (!(after === null || (isRecord(after) && hasExactKeys(after, ['title', 'seriesId']) && isBoundedString(after.title, 80) && validUuid(after.seriesId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'createSeries': {
      const input = requireInput(value.input, ['title', 'note'], tentativeId);
      if (!isBoundedString(input.title, 400) || !isBoundedString(input.note, 4_000, true)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectSeries': {
      const input = requireInput(value.input, ['seriesId'], tentativeId);
      if (!validUuid(input.seriesId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'previewSeriesMembershipChange': {
      const input = requireInput(value.input, ['seriesId', 'bookId', 'kind'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.bookId) || (input.kind !== 'add' && input.kind !== 'remove')) throw new ProtocolError(tentativeId);
      break;
    }
    case 'changeSeriesMembership': {
      const input = requireInput(value.input, ['seriesId', 'bookId', 'kind', 'previewDigest'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.bookId) || (input.kind !== 'add' && input.kind !== 'remove') ||
          !isBoundedString(input.previewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.previewDigest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectBookSeries': {
      const input = requireInputWithOptional(value.input, ['bookId'], ['membershipsAfter'], tentativeId);
      if (!validUuid(input.bookId) || !optionalOrNull(input, 'membershipsAfter', (after) =>
        isRecord(after) && hasExactKeys(after, ['title', 'seriesId']) && isBoundedString(after.title, 80) && validUuid(after.seriesId))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 书系's further pages (Issue #63 review): each starts after one item, and 查找 names at most a line of words.
    case 'inspectSeriesMembers': {
      const input = requireInput(value.input, ['seriesId', 'after'], tentativeId);
      const after = input.after;
      if (!validUuid(input.seriesId) || !(after === null || (isRecord(after) && hasExactKeys(after, ['joinedAt', 'bookId']) &&
          isBoundedString(after.joinedAt, 40) && CURSOR_INSTANT.test(after.joinedAt) && validUuid(after.bookId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectSeriesCandidates': {
      const input = requireInput(value.input, ['seriesId', 'text', 'after'], tentativeId);
      const after = input.after;
      if (!validUuid(input.seriesId) || !isBoundedString(input.text, 2 * MAX_SERIES_CANDIDATE_QUERY_CHARACTERS, true) || /[\r\n]/u.test(input.text) ||
          !(after === null || (isRecord(after) && hasExactKeys(after, ['title', 'bookId']) && isBoundedString(after.title, 180) && validUuid(after.bookId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectSeriesHistory': {
      const input = requireInput(value.input, ['seriesId', 'bookId', 'after'], tentativeId);
      const after = input.after;
      if (!((input.seriesId === null) !== (input.bookId === null)) || !(input.seriesId === null || validUuid(input.seriesId)) ||
          !(input.bookId === null || validUuid(input.bookId)) ||
          !(after === null || (isRecord(after) && hasExactKeys(after, ['recordedAt', 'seriesId', 'bookId', 'ordinal']) &&
            isBoundedString(after.recordedAt, 40) && CURSOR_INSTANT.test(after.recordedAt) && validUuid(after.seriesId) && validUuid(after.bookId) &&
            Number.isSafeInteger(after.ordinal) && (after.ordinal as number) >= 1))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 书系知识 (Issue #63, S28b): a candidate names its Series, a new item by name and class or an existing one, its words and —
    // when it cites a member Book's manuscript — the exact span as a mark names one; a review and a promotion name the candidate.
    case 'proposeSeriesKnowledge': {
      const input = requireInput(value.input, ['seriesId', 'target', 'content', 'span'], tentativeId);
      if (!validUuid(input.seriesId) || !validKnowledgeTarget(input.target) || !isBoundedString(input.content, 8_000) || !validKnowledgeSpan(input.span)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectSeriesKnowledgeReview': {
      const input = requireInputWithOptional(value.input, ['seriesId', 'candidateId'], ['conflictsPage'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.candidateId)) throw new ProtocolError(tentativeId);
      const page = input.conflictsPage;
      if (page !== undefined && (!isRecord(page) || !hasExactKeys(page, ['candidateVersion', 'reviewDigest', 'after']) ||
          !isSafeInteger(page.candidateVersion, 1) || !isSafeInteger(page.after, 0) ||
          !isBoundedString(page.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(page.reviewDigest))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'editSeriesKnowledgeCandidate': {
      const input = requireInput(value.input, ['seriesId', 'candidateId', 'expectedVersion', 'target', 'content'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.candidateId) || !isSafeInteger(input.expectedVersion, 1) || !validKnowledgeTarget(input.target) ||
          !isBoundedString(input.content, 8_000)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'promoteSeriesKnowledge': {
      const input = requireInput(value.input, ['seriesId', 'candidateId', 'candidateVersion', 'reviewDigest', 'reuseScope', 'conflictDisposition'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.candidateId) || !isSafeInteger(input.candidateVersion, 1) ||
          !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
          !(SERIES_KNOWLEDGE_REUSE_SCOPES as readonly unknown[]).includes(input.reuseScope) ||
          (input.conflictDisposition !== 'none' && input.conflictDisposition !== 'preserved')) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 书系知识's further pages (Issue #63 review): each starts after one item of its own list, and 查找条目 names a line of words.
    case 'inspectSeriesKnowledgeItems': {
      const input = requireInput(value.input, ['seriesId', 'text', 'after'], tentativeId);
      const after = input.after;
      if (!validUuid(input.seriesId) || !isBoundedString(input.text, 2 * MAX_SERIES_KNOWLEDGE_QUERY_CHARACTERS, true) || /[\r\n]/u.test(input.text) ||
          !(after === null || (isRecord(after) && hasExactKeys(after, ['subject', 'itemId']) && isBoundedString(after.subject, 2 * MAX_SERIES_KNOWLEDGE_SUBJECT_CHARACTERS) &&
            validUuid(after.itemId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectSeriesKnowledgeCandidates': {
      const input = requireInput(value.input, ['seriesId', 'after'], tentativeId);
      const after = input.after;
      if (!validUuid(input.seriesId) || !(after === null || (isRecord(after) && hasExactKeys(after, ['firstAt', 'candidateId']) &&
          isBoundedString(after.firstAt, 40) && CURSOR_INSTANT.test(after.firstAt) && validUuid(after.candidateId)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectSeriesKnowledgeConflicts': {
      const input = requireInput(value.input, ['seriesId', 'itemId', 'revisionId', 'after'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.itemId) || !validUuid(input.revisionId) || !isSafeInteger(input.after, 0)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectSeriesKnowledgeRevisions': {
      const input = requireInput(value.input, ['seriesId', 'itemId', 'before'], tentativeId);
      if (!validUuid(input.seriesId) || !validUuid(input.itemId) || !(input.before === null || isSafeInteger(input.before, 1))) throw new ProtocolError(tentativeId);
      break;
    }
    // 书系检索排除 (Issue #64, S29b): a page of one kind's targets after one of them; a page of revisions after one; and an exclusion
    // revision with its preview — an action, the exclusion it supersedes or the target it adds, a line of reason — and the
    // digest of the preview the editor saw.
    case 'inspectSeriesExclusionTargets': {
      const input = requireInput(value.input, ['seriesId', 'kind', 'after'], tentativeId);
      const after = input.after;
      if (!validUuid(input.seriesId) || !SERIES_EXCLUSION_TARGET_KINDS.includes(input.kind as SeriesExclusionTargetKind) ||
          !(after === null || (isRecord(after) && hasExactKeys(after, ['key', 'id']) && isBoundedString(after.key, 400) && isBoundedString(after.id, 64)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectSeriesExclusionHistory': {
      const input = requireInput(value.input, ['seriesId', 'after'], tentativeId);
      const after = input.after;
      if (!validUuid(input.seriesId) || !isRecord(after) || !hasExactKeys(after, ['recordedAt', 'revisionId']) ||
          !isBoundedString(after.recordedAt, 40) || !CURSOR_INSTANT.test(after.recordedAt) || !validUuid(after.revisionId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'previewSeriesExclusion':
    case 'recordSeriesExclusion': {
      const record = value.op === 'recordSeriesExclusion';
      const input = requireInput(value.input, ['seriesId', 'action', 'exclusionId', 'target', 'reason', ...(record ? ['previewDigest'] : [])], tentativeId);
      const target = input.target;
      if (!validUuid(input.seriesId) || !SERIES_EXCLUSION_ACTIONS.includes(input.action as SeriesExclusionAction) ||
          !(input.exclusionId === null || validUuid(input.exclusionId)) ||
          !(target === null || (isRecord(target) && hasExactKeys(target, ['kind', 'id']) &&
            SERIES_EXCLUSION_TARGET_KINDS.includes(target.kind as SeriesExclusionTargetKind) && isBoundedString(target.id, 64))) ||
          !isBoundedString(input.reason, 2_000, true) ||
          (record && (!isBoundedString(input.previewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.previewDigest)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectWordTrackedEditSample': {
      const input = requireInput(value.input, ['bookId', 'sampleId', 'sampleDigest', 'after'], tentativeId);
      const after = input.after;
      const cursorValid = after === null || isRecord(after) &&
        hasExactKeys(after, ['schema', 'sampleDigest', 'detailDigest', 'section', 'entryOrdinal', 'field', 'codeUnitOffset']) &&
        after.schema === 'ai7.word-sample-cursor/1' && after.sampleDigest === input.sampleDigest &&
        typeof after.detailDigest === 'string' && HEX_DIGEST_PATTERN.test(after.detailDigest) &&
        typeof after.section === 'string' && ['before', 'after', 'events', 'imports'].includes(after.section) &&
        typeof after.field === 'string' && ['text', 'rawId', 'rawAuthor', 'rawDate', 'rangeName', 'record'].includes(after.field) &&
        isSafeInteger(after.entryOrdinal, 0) && isSafeInteger(after.codeUnitOffset, 0) && (after.field !== 'record' || after.codeUnitOffset === 0);
      if (!validUuid(input.bookId) || typeof input.sampleId !== 'string' || !/^wts_[0-9a-f]{64}$/u.test(input.sampleId) ||
        typeof input.sampleDigest !== 'string' || !HEX_DIGEST_PATTERN.test(input.sampleDigest) || !cursorValid) throw new ProtocolError(tentativeId);
      break;
    }
    // 知识库 › 社级编辑记忆 (Issue #911): the house record takes no input; 质量与学习's edit signals, the house or one Book.
    case 'inspectEditorialLearning': {
      const input = requireInputWithOptional(value.input, ['signalOffset', 'itemOffset'], ['exclusionOffset', 'detailItemId', 'historyOffset', 'sourceOffset'], tentativeId);
      if (![input.signalOffset, input.itemOffset, input.exclusionOffset ?? 0, input.historyOffset ?? 0, input.sourceOffset ?? 0].every((offset) => Number.isSafeInteger(offset) && Number(offset) >= 0 && Number(offset) <= 1_000_000) ||
        input.detailItemId !== undefined && !validUuid(input.detailItemId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'recordLearningReasonAsk': {
      if (!isRecord(value.input)) throw new ProtocolError(tentativeId);
      const action = value.input.action;
      const input = requireInput(value.input, action === 'offer' ? ['action', 'decisionId', 'frequency']
        : action === 'answer' ? ['action', 'askId', 'choice', 'text', 'frequency'] : ['action', 'askId', 'frequency'], tentativeId);
      if (!['often', 'occasionally', 'off'].includes(String(input.frequency)) ||
        !(action === 'offer' ? validUuid(input.decisionId) : (action === 'answer' || action === 'dismiss') && validUuid(input.askId)) ||
        action === 'answer' && (!(input.choice === null || isBoundedString(input.choice, 80)) || !(input.text === null || isBoundedString(input.text, 2_048)))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'changeEditorialLearning': {
      if (!isRecord(value.input)) throw new ProtocolError(tentativeId);
      const kind = value.input.kind;
      if (kind === 'material') {
        const input = requireInput(value.input, ['kind', 'signalId'], tentativeId);
        if (!validUuid(input.signalId)) throw new ProtocolError(tentativeId);
      } else {
        const input = requireInput(value.input, kind === 'switch' ? ['kind', 'enabled', 'expectedEntries', ...(value.input.curation === undefined ? [] : ['curation', 'offerDigest'])] : ['kind', 'bookId', 'excluded', 'expectedEntries'], tentativeId);
        if (input.curation !== undefined && (kind !== 'switch' || input.enabled !== true || typeof input.offerDigest !== 'string' || !HEX_DIGEST_PATTERN.test(input.offerDigest) || !validCurationBudget(input.curation))) throw new ProtocolError(tentativeId);
        if (!Number.isSafeInteger(input.expectedEntries) || Number(input.expectedEntries) < 0 ||
            !(kind === 'switch' ? typeof input.enabled === 'boolean' : kind === 'book' && validUuid(input.bookId) && typeof input.excluded === 'boolean')) throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'createEditorialMemory': {
      if (isRecord(value.input) && value.input.schema === 'ai7.global-editorial-memory/2') {
        const input = requireInput(value.input, ['schema', 'actionId', 'signalIds', 'applicability', 'title', 'editorialDimension', 'confidence'], tentativeId);
        const scope = input.applicability;
        if (!validUuid(input.actionId) || !Array.isArray(input.signalIds) || input.signalIds.length < 1 || input.signalIds.length > 10 ||
          !input.signalIds.every(validUuid) || new Set(input.signalIds).size !== input.signalIds.length ||
          !isRecord(scope) || !(scope.kind === 'house' && hasExactKeys(scope, ['kind']) || scope.kind === 'book' && hasExactKeys(scope, ['kind', 'bookId']) && validUuid(scope.bookId)) ||
          !isBoundedString(input.title, MAX_FRAME_BYTES) || !isBoundedString(input.editorialDimension, 80) || typeof input.confidence !== 'number' ||
          !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) throw new ProtocolError(tentativeId);
        break;
      }
      const input = requireInput(value.input, ['clientMemoryId', 'signalId', 'title', 'editorialDimension', 'confidence'], tentativeId);
      if (!validUuid(input.clientMemoryId) || !validUuid(input.signalId) || !isBoundedString(input.title, MAX_FRAME_BYTES) || !isBoundedString(input.editorialDimension, 80) ||
          typeof input.confidence !== 'number' || !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) throw new ProtocolError(tentativeId);
      break;
    }
    case 'acceptEditorialMemory':
    case 'deactivateEditorialMemory': {
      const input = value.op === 'acceptEditorialMemory' ? requireInput(value.input, ['itemId', 'expectedVersionId', 'actionId'], tentativeId)
        : requireInputWithOptional(value.input, ['itemId', 'expectedVersionId'], ['actionId'], tentativeId);
      if (!validUuid(input.itemId) || !validUuid(input.expectedVersionId) || input.actionId !== undefined && !validUuid(input.actionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'reenableReviewPreference':
    case 'deleteReviewPreference': {
      const input = requireInput(value.input, ['itemId', 'expectedRevisionId', 'actionId'], tentativeId);
      if (!isBoundedString(input.itemId, 180) || !isBoundedString(input.expectedRevisionId, 180) || !validUuid(input.actionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectHouseReviewPreference':
    case 'rebuildHouseReviewPreference': {
      requireInput(value.input, [], tentativeId);
      break;
    }
    case 'inspectEditQualitySignals': {
      const input = requireInputWithOptional(value.input, ['bookId'], ['preferenceAfter'], tentativeId);
      if (!(input.bookId === null || validUuid(input.bookId))) throw new ProtocolError(tentativeId);
      const after = input.preferenceAfter;
      if (!(after == null || isRecord(after) && hasExactKeys(after, ['bookId', 'versionId']) && validUuid(after.bookId) && (after.versionId === null || validUuid(after.versionId)))) throw new ProtocolError(tentativeId);
      break;
    }
    // 质量与学习 › 学习准入 (Issue #61, S26b): every Book's Learning Material, or one Book's.
    case 'inspectLearningMaterials': {
      const input = requireInput(value.input, ['bookId', 'after'], tentativeId);
      const after = input.after;
      if (!(input.bookId === null || validUuid(input.bookId)) ||
          !(after === null || (isRecord(after) && hasExactKeys(after, ['bookTitle', 'bookId', 'orderedAt', 'materialKey']) &&
            isBoundedString(after.bookTitle, 180) && validUuid(after.bookId) && isBoundedString(after.orderedAt, 40) &&
            CURSOR_INSTANT.test(after.orderedAt) && validLearningMaterialKey(after.materialKey)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 质量与学习 › 学习回溯 (Issue #62, S27a): filters over every material before the page, with one exclusive cursor.
    case 'inspectLearningAudit': {
      const input = requireInputWithOptional(value.input, [], ['bookId', 'seriesId', 'kind', 'standing', 'recordedFrom', 'recordedBefore', 'query', 'after'], tentativeId);
      const instant = (candidate: unknown): boolean => typeof candidate === 'string' && CURSOR_INSTANT.test(candidate) &&
        Number.isFinite(Date.parse(candidate)) && new Date(candidate).toISOString() === candidate;
      if (!optionalOrNull(input, 'bookId', validUuid) ||
          !optionalOrNull(input, 'seriesId', validUuid) ||
          !optionalOrNull(input, 'kind', (kind) => LEARNING_MATERIAL_KINDS.some((known) => known === kind)) ||
          !optionalOrNull(input, 'standing', (standing) => LEARNING_AUDIT_STANDINGS.some((known) => known === standing)) ||
          !optionalOrNull(input, 'recordedFrom', instant) ||
          !optionalOrNull(input, 'recordedBefore', instant) ||
          (typeof input.recordedFrom === 'string' && typeof input.recordedBefore === 'string' && input.recordedFrom >= input.recordedBefore) ||
          !optionalOrNull(input, 'query', (query) => isBoundedString(query, MAX_LEARNING_AUDIT_QUERY, true)) ||
          !optionalOrNull(input, 'after', (after) => isRecord(after) && hasExactKeys(after, ['bookTitle', 'bookId', 'orderedAt', 'materialKey']) &&
            isBoundedString(after.bookTitle, 180) && validUuid(after.bookId) && isBoundedString(after.orderedAt, 40) &&
            CURSOR_INSTANT.test(after.orderedAt) && validLearningMaterialKey(after.materialKey))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // One material's Learning Lineage Explorer, by its Book and place.
    case 'inspectLearningLineage': {
      const input = requireInput(value.input, ['bookId', 'materialKey'], tentativeId);
      if (!validUuid(input.bookId) || !validLearningMaterialKey(input.materialKey)) throw new ProtocolError(tentativeId);
      break;
    }
    // 停止今后使用: one Book, its selected materials each at the version and decision count read, and — to record — the
    // exact preview; whether each still stands so is the store's.
    case 'previewLearningRemediation':
    case 'recordLearningRemediation': {
      const input = value.op === 'previewLearningRemediation'
        ? requireInput(value.input, ['bookId', 'items'], tentativeId)
        : requireInput(value.input, ['bookId', 'items', 'previewDigest'], tentativeId);
      if (!validUuid(input.bookId) || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > MAX_LEARNING_REMEDIATION_ITEMS ||
          !input.items.every((item) => isRecord(item) && hasExactKeys(item, ['materialKey', 'materialDigest', 'expectedDecisions']) &&
            validLearningMaterialKey(item.materialKey) && isBoundedString(item.materialDigest, 64) && HEX_DIGEST_PATTERN.test(item.materialDigest) &&
            Number.isSafeInteger(item.expectedDecisions) && (item.expectedDecisions as number) >= 0) ||
          (value.op === 'recordLearningRemediation' && !(isBoundedString(input.previewDigest, 64) && HEX_DIGEST_PATTERN.test(input.previewDigest)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // One material by its Book and place, as its Review Card reads it.
    case 'inspectLearningMaterial': {
      const input = requireInput(value.input, ['bookId', 'materialKey'], tentativeId);
      if (!validUuid(input.bookId) || !validLearningMaterialKey(input.materialKey)) throw new ProtocolError(tentativeId);
      break;
    }
    // 记录学习准入决定: the material by its place and exact version, how many decisions the editor saw, one choice of the closed
    // set, and an optional note; whether the material still stands so is the store's.
    case 'decideLearningMaterial': {
      const input = requireInput(value.input, ['bookId', 'materialKey', 'materialDigest', 'expectedDecisions', 'choice', 'note'], tentativeId);
      if (!validUuid(input.bookId) || !validLearningMaterialKey(input.materialKey) ||
          !isBoundedString(input.materialDigest, 64) || !HEX_DIGEST_PATTERN.test(input.materialDigest) ||
          !Number.isSafeInteger(input.expectedDecisions) || (input.expectedDecisions as number) < 0 ||
          (input.choice !== 'book' && input.choice !== 'house' && input.choice !== 'excluded' && input.choice !== 'deferred') ||
          !(input.note === null || isBoundedString(input.note, 4_000, true))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 定归属 or 定学习准入: the item, how many decisions the editor saw, and one decision of the closed shapes.
    case 'decideLibraryMaterial': {
      const input = requireInput(value.input, ['materialId', 'expectedDecisions', 'decision'], tentativeId);
      if (!validUuid(input.materialId) || !Number.isSafeInteger(input.expectedDecisions) || (input.expectedDecisions as number) < 0 ||
          !validLibraryDecision(input.decision)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 停用 (Issue #421): a rule names itself; which Book it belongs to is the store's to know.
    case 'deactivateDefaultExecutionRule': {
      const input = requireInput(value.input, ['ruleId'], tentativeId);
      if (!validUuid(input.ruleId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 后台分析登记 (Issue #95, S39): the route's Book; `登记` names the disclosure it confirmed and one of the two starting points,
    // and `撤销登记` the Enrollment it revokes.
    case 'inspectBackgroundAnalysisEnrollment': {
      const input = requireInputWithOptional(value.input, ['bookId'], ['kind'], tentativeId);
      if (!validUuid(input.bookId) || (input.kind !== undefined && !isBoundedString(input.kind, 120))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'enrollBackgroundAnalysis': {
      // The scope it covers and the tokens ceiling, which 登记 requires (Issue #864).
      const input = requireInputWithOptional(value.input, ['bookId', 'disclosureDigest', 'startingPoint', 'scope', 'ceilingTokens'], ['kind'], tentativeId);
      const scope = requireInput(input.scope, ['kind', 'seriesId'], tentativeId);
      if ((input.kind !== undefined && !isBoundedString(input.kind, 120)) || !validUuid(input.bookId) || !isBoundedString(input.disclosureDigest, 64) || !HEX_DIGEST_PATTERN.test(input.disclosureDigest) ||
          (input.startingPoint !== 'prospective' && input.startingPoint !== 'backfill') ||
          !(scope.kind === 'series' ? validUuid(scope.seriesId) : (scope.kind === 'book' || scope.kind === 'all-books') && scope.seriesId === null) ||
          typeof input.ceilingTokens !== 'number' || !Number.isSafeInteger(input.ceilingTokens) || input.ceilingTokens < 1 ||
          input.ceilingTokens > BACKGROUND_ANALYSIS_CEILING_MAX) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'revokeBackgroundAnalysisEnrollment': {
      const input = requireInput(value.input, ['bookId', 'enrollmentId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.enrollmentId)) throw new ProtocolError(tentativeId);
      break;
    }
    // `暂停` / `续行` (Issue #864): the Enrollment and which of the two.
    case 'holdBackgroundAnalysisEnrollment': {
      const input = requireInput(value.input, ['bookId', 'enrollmentId', 'hold'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.enrollmentId) || (input.hold !== 'pause' && input.hold !== 'resume')) throw new ProtocolError(tentativeId);
      break;
    }
    // 联网后开始任务 for every other kind with a plan (Issue #760, S74c): the kind, its Task — a Task Intent or a Review Run —
    // and exactly the digests 开始任务 would bind: one plan envelope's for a ledger Task, every Task-backed category's for a
    // Review Run; never both. Whether they still stand is the store's to decide.
    // 空闲时处理 (Issue #1089) takes the same shape and also starts a baseline analysis, which 联网后开始任务 leaves to its own
    // operation; J-03's fixed Task only records an authorization, so it never waits for either.
    case 'startTaskWhenIdle':
    case 'startTaskWhenOnline': {
      const input = requireInput(value.input, ['bookId', 'kind', 'ref', 'planEnvelopeDigest', 'planDigests'], tentativeId);
      const review = input.kind === 'review-run';
      const kindAdmitted = START_WHEN_ONLINE_TASK_KINDS.includes(input.kind as never) || (value.op === 'startTaskWhenIdle' && input.kind === 'baseline-analysis');
      if (!validUuid(input.bookId) || !kindAdmitted || !validUuid(input.ref) ||
          !Array.isArray(input.planDigests) ||
          (review
            ? input.planEnvelopeDigest !== null ||
              !input.planDigests.every((entry) => isRecord(entry) && hasExactKeys(entry, ['categoryId', 'planEnvelopeDigest']) &&
                isBoundedString(entry.planEnvelopeDigest, 64) && HEX_DIGEST_PATTERN.test(entry.planEnvelopeDigest)) ||
              !validReviewCategoryIds(input.planDigests.map((entry: Record<string, unknown>) => entry.categoryId), 0)
            : !isBoundedString(input.planEnvelopeDigest, 64) || !HEX_DIGEST_PATTERN.test(input.planEnvelopeDigest) || input.planDigests.length !== 0)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'cancelWaitingTask': {
      const input = requireInput(value.input, ['bookId', 'kind', 'ref'], tentativeId);
      if (!validUuid(input.bookId) || !START_WHEN_ONLINE_TASK_KINDS.includes(input.kind as never) || !validUuid(input.ref)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 取消 while a Run waits (Issue #502), and 取消任务 once it started (Issue #422): the Task Intent names it, within
    // the route's Book.
    case 'cancelWaitingBaselineAnalysis':
    case 'cancelBaselineAnalysisRun':
    // 暂停 and 续行 (Issue #422, S76b) name the Task Intent as 取消任务 does.
    case 'pauseBaselineAnalysisRun':
    case 'resumeBaselineAnalysisRun': {
      const input = requireInput(value.input, ['bookId', 'taskIntentId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.taskIntentId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 审阅 (Issue #417). A Review Run is named by its identity within the route's Book; which categories
    // exist, what a scope can read and whether a plan still stands are the store's to decide.
    case 'inspectReviewWorkspace': {
      // The Run to open, and — each optional, `null` or absent for none — the page cursor and the four
      // filters of the results; a filter is a view and never names more than a Run already holds.
      const input = requireInputWithOptional(value.input, ['bookId', 'reviewRunId'], [...REVIEW_FINDING_PAGE_KEYS, 'executionConfig'], tentativeId);
      if (input.executionConfig !== undefined && !validRuntimeExecutionConfig(input.executionConfig)) throw new ProtocolError(tentativeId);
      if (!validUuid(input.bookId) || !(input.reviewRunId === null || validUuid(input.reviewRunId)) ||
          !optionalOrNull(input, 'findingsAfterOrdinal', (after) => isSafeInteger(after, 1)) ||
          !optionalOrNull(input, 'excludedAfterOrdinal', (after) => isSafeInteger(after, 1)) ||
          !optionalOrNull(input, 'categoryId', isReviewCategoryId) ||
          !optionalOrNull(input, 'severity', (severity) => REVIEW_FINDING_SEVERITIES.includes(severity as ReviewFindingSeverity)) ||
          !optionalOrNull(input, 'status', (status) => REVIEW_FINDING_STATUSES.includes(status as ReviewFindingStatus)) ||
          !optionalOrNull(input, 'chapterBlockId', (blockId) => isBoundedString(blockId, 28) && MARK_BLOCK_PATTERN.test(blockId))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectHouseWordList':
    case 'saveHouseWordList': {
      try {
        if (value.op === 'inspectHouseWordList') validateInspectHouseWordListInput(value.input);
        else validateSaveHouseWordListInput(value.input);
      } catch { throw new ProtocolError(tentativeId); }
      break;
    }
    case 'launchReviewRun':
    case 'prepareReviewRun': {
      // A sheet pre-filled from a Captured Procedure (Issue #65, S30) names the exact version and digest it was filled from.
      const input = requireInputWithOptional(value.input, ['bookId', 'categoryIds', 'scope'], ['capturedProcedure', 'procedureDefinition', 'materialIds', 'seriesId', 'localCheck', 'decisionId', ...(value.op === 'launchReviewRun' ? ['clientCommandId', 'executionConfig', 'reviewModelTiers', 'rememberedChoice', 'evidenceAssuranceLevel', 'startWhen', 'relaunchOf', 'planEdits', 'skills', 'brief', 'previewed', 'confirmedWithoutChapters'] : [])], tentativeId);
      if (input.reviewModelTiers !== undefined && !validReviewModelTiers(input.reviewModelTiers)) throw new ProtocolError(tentativeId);
      if (!validReviewExecution(input)) throw new ProtocolError(tentativeId);
      if (input.relaunchOf !== undefined && !validTaskRelaunchSource(input.relaunchOf)) throw new ProtocolError(tentativeId);
      if (input.decisionId !== undefined && (!validUuid(input.decisionId) || !Array.isArray(input.categoryIds) || input.categoryIds.length !== 1 || input.categoryIds[0] !== 'factual-review')) throw new ProtocolError(tentativeId);
      if (value.op === 'launchReviewRun' && (!validUuid(input.clientCommandId) ||
          (input.evidenceAssuranceLevel !== undefined && (!Array.isArray(input.categoryIds) || !input.categoryIds.includes('factual-review'))))) throw new ProtocolError(tentativeId);
      // A composite version (Issue #1173) names the exact Procedure Definition; its members, 确定性检查 first, are the categories.
      const composite = input.procedureDefinition != null;
      if (!optionalOrNull(input, 'procedureDefinition', procedureDefinitionPin) || (composite && (input.capturedProcedure != null || input.decisionId !== undefined))) throw new ProtocolError(tentativeId);
      if (input.localCheck !== undefined && (!validLocalOptions(input.localCheck) || !Array.isArray(input.categoryIds) || input.categoryIds[0] !== 'local-text-check' || (!composite && input.categoryIds.length !== 1))) throw new ProtocolError(tentativeId);
      if (Array.isArray(input.categoryIds) && input.categoryIds.includes('local-text-check') &&
        (!validLocalOptions(input.localCheck) || input.capturedProcedure != null || input.seriesId != null || (Array.isArray(input.materialIds) && input.materialIds.length > 0))) throw new ProtocolError(tentativeId);
      if (!optionalOrNull(input, 'seriesId', validUuid)) throw new ProtocolError(tentativeId);
      if (!validUuid(input.bookId) || !Array.isArray(input.categoryIds) || !validReviewCategoryIds(input.categoryIds, 1) ||
          !validReviewRunScope(input.scope) ||
          !(input.materialIds === undefined || (Array.isArray(input.materialIds) && input.materialIds.length <= MAX_WRITING_MATERIALS && input.materialIds.every(validUuid))) ||
          !optionalOrNull(input, 'capturedProcedure', (pin) => isRecord(pin) && hasExactKeys(pin, ['versionId', 'documentSha256']) &&
            validUuid(pin.versionId) && isBoundedString(pin.documentSha256, 64) && HEX_DIGEST_PATTERN.test(pin.documentSha256))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 可复用工序 (Issue #65, plan slice S30; ADR 0087): each names the route's Book where it reads one, and the version or
    // procedure it acts on; the words an editor writes are bounded here and held to their grapheme bounds by the service.
    case 'inspectProcedureCapture': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'procedureLibrary': {
      const input = value.input, pin = procedureDefinitionPin;
      if (!isRecord(input)) throw new ProtocolError(tentativeId);
      if (input.action === 'inspect' && hasExactKeys(input, ['action'])) break;
      // 工序推荐 in the library (Issue #1173): the same bounded intent the review sheet sends, read for one chosen Book.
      if (input.action === 'recommend' && hasExactKeys(input, ['action', 'input']) && isRecord(input.input) &&
        hasExactKeys(input.input, ['bookId', 'goal', 'taskKind', 'scope', 'categoryIds']) && validUuid(input.input.bookId) && isBoundedString(input.input.goal, 2000, true) &&
        ['review-run', 'baseline-analysis', 'writing', 'unclassified'].includes(String(input.input.taskKind)) && ['whole', 'chapters', 'selection'].includes(String(input.input.scope)) &&
        Array.isArray(input.input.categoryIds) && validReviewCategoryIds(input.input.categoryIds, 0)) break;
      if (input.action === 'stop' && hasExactKeys(input, ['action', 'procedure']) && pin(input.procedure)) break;
      if (input.action === 'select' && hasExactKeys(input, ['action', 'bookId', 'procedure']) && validUuid(input.bookId) && pin(input.procedure)) break;
      const edit = input.input;
      if (input.action !== 'save' || !hasExactKeys(input, ['action', 'input']) || !isRecord(edit) ||
        !hasExactKeys(edit, ['procedureId', 'basedOn', 'title', 'editorInstruction', 'stages', ...['captureRunId', 'skills'].filter((key) => edit[key] !== undefined)]) || !validProcedureSkills(edit.skills) ||
        !(edit.procedureId === null || isBoundedString(edit.procedureId, 160)) || !pin(edit.basedOn) || !isBoundedString(edit.title, 1024) ||
        !isBoundedString(edit.editorInstruction, 12000, true) || (edit.captureRunId !== undefined && !validUuid(edit.captureRunId)) ||
        !Array.isArray(edit.stages) || edit.stages.length === 0 || edit.stages.length > 16 || !edit.stages.every((stage) => isRecord(stage) &&
          hasExactKeys(stage, ['stageType', 'inputs', 'toolWhitelist', 'parallelism', 'outputTemplateId', 'exemptionRules', 'budgetShare', 'web', ...(stage.deferred === true ? ['deferred'] : [])]) &&
          isBoundedString(stage.stageType, 80) && Array.isArray(stage.inputs) && stage.inputs.length <= 16 && stage.inputs.every((item) => isBoundedString(item, 160)) &&
          Array.isArray(stage.toolWhitelist) && stage.toolWhitelist.length <= 16 && stage.toolWhitelist.every((item) => isBoundedString(item, 80)) &&
          isSafeInteger(stage.parallelism, 1) && isBoundedString(stage.outputTemplateId, 160) && typeof stage.web === 'boolean' &&
          typeof stage.budgetShare === 'number' && Number.isFinite(stage.budgetShare) && stage.budgetShare >= 0 && stage.budgetShare <= 1 &&
          Array.isArray(stage.exemptionRules) && stage.exemptionRules.length <= 20 && stage.exemptionRules.every((rule) => isBoundedString(rule, 12000, true)))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'saveCapturedProcedure': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId', 'categoryIds', 'scopeSlot', 'title', 'procedureId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId) || !Array.isArray(input.categoryIds) || !validReviewCategoryIds(input.categoryIds, 1) ||
          (input.scopeSlot !== 'whole' && input.scopeSlot !== 'chapters') || !isBoundedString(input.title, 1024) ||
          (input.procedureId !== null && !validUuid(input.procedureId))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'importSkillPackage': {
      // Exactly one: the picked path to disclose, or the acquisition the editor keeps.
      const input = requireInput(value.input, ['path', 'keep'], tentativeId);
      const disclose = input.keep === null && isBoundedString(input.path, 2048) && input.path.length > 0;
      if (!disclose && !(input.path === null && validUuid(input.keep))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'validateImportedSkill': {
      const input = requireInput(value.input, ['revisionId'], tentativeId);
      if (!validUuid(input.revisionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'installImportedSkill':
    case 'enableImportedSkill': {
      const input = requireInput(value.input, op === 'enableImportedSkill' ? ['revisionId', 'bookId', 'previewDigest'] : ['revisionId', 'previewDigest'], tentativeId);
      if (!validUuid(input.revisionId) || !isBoundedString(input.previewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.previewDigest) || (op === 'enableImportedSkill' && !validUuid(input.bookId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectImportedSkills': {
      const input = requireInput(value.input, ['revisionId', 'before'], tentativeId);
      if ((input.revisionId !== null && !validUuid(input.revisionId)) || (input.before !== null && !validUuid(input.before))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'checkImportedSkillUpdate': {
      // Exactly one: the picked path to disclose against the Skill, or the acquisition the editor keeps.
      const input = requireInput(value.input, ['skillId', 'path', 'keep'], tentativeId);
      const disclose = input.keep === null && isBoundedString(input.path, 2048) && input.path.length > 0;
      if (!validUuid(input.skillId) || (!disclose && !(input.path === null && validUuid(input.keep)))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectImportedSkillUpdate':
    case 'dismissImportedSkillUpdate': {
      const input = requireInput(value.input, ['candidateId'], tentativeId);
      if (!validUuid(input.candidateId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'adoptImportedSkillUpdate': {
      const input = requireInput(value.input, ['candidateId', 'reviewDigest', 'acceptItems', 'upstreamPaths'], tentativeId);
      const texts = (list: unknown, limit: number, count = 64): boolean => Array.isArray(list) && list.length <= count && list.every((item) => isBoundedString(item, limit));
      // Acknowledgements name the converter's findings verbatim, including prefixes on 4096-character declarations and
      // unrecognized field names bounded by the source package. Its byte bound is a conservative ceiling for both finding
      // length and count; the existing MAX_FRAME_BYTES still bounds the whole request. Conflict-path bounds stay unchanged.
      if (!validUuid(input.candidateId) || !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
        !texts(input.acceptItems, MAX_SKILL_PACKAGE_BYTES, MAX_SKILL_PACKAGE_BYTES) || !texts(input.upstreamPaths, 240)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'createImportedSkillUpdateRule': {
      const input = requireInput(value.input, ['skillId', 'confirmation'], tentativeId);
      if (!validUuid(input.skillId) || !isBoundedString(input.confirmation, 200)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'revokeImportedSkillUpdateRule': {
      const input = requireInput(value.input, ['skillId'], tentativeId);
      if (!validUuid(input.skillId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'rollbackImportedSkill': {
      const input = requireInput(value.input, ['skillId', 'revisionId'], tentativeId);
      if (!validUuid(input.skillId) || !validUuid(input.revisionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'recommendProcedures': {
      const input = requireInput(value.input, ['bookId', 'goal', 'taskKind', 'scope', 'categoryIds'], tentativeId);
      if (!validUuid(input.bookId) || !isBoundedString(input.goal, 2000) || !['review-run', 'baseline-analysis', 'writing', 'unclassified'].includes(String(input.taskKind)) ||
        !['whole', 'chapters', 'selection'].includes(String(input.scope)) || !Array.isArray(input.categoryIds) || !validReviewCategoryIds(input.categoryIds, 0)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectCapturedProcedure':
    case 'inspectDeveloperProposal': {
      const key = op === 'inspectCapturedProcedure' ? 'procedureId' : 'proposalId';
      const input = requireInput(value.input, [key, 'before'], tentativeId);
      if (!validUuid(input[key]) || (input.before !== null && !isSafeInteger(input.before, 1))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectDeveloperProposalVersion': {
      const input = requireInput(value.input, ['proposalVersionId'], tentativeId);
      if (!validUuid(input.proposalVersionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'previewCapturedProcedureValidation': {
      const input = requireInput(value.input, ['versionId'], tentativeId);
      if (!validUuid(input.versionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'enableCapturedProcedure': {
      const input = requireInput(value.input, ['versionId', 'previewDigest'], tentativeId);
      if (!validUuid(input.versionId) || !isBoundedString(input.previewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.previewDigest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'previewCapturedProcedureStop': {
      const input = requireInput(value.input, ['procedureId', 'versionId'], tentativeId);
      if (!validUuid(input.procedureId) || (input.versionId !== null && !validUuid(input.versionId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'stopCapturedProcedure': {
      // 停用 confirms exactly the 停用… preview the editor read (Issue #66, S31).
      const input = requireInput(value.input, ['procedureId', 'versionId', 'previewDigest'], tentativeId);
      if (!validUuid(input.procedureId) || (input.versionId !== null && !validUuid(input.versionId)) ||
          !isBoundedString(input.previewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.previewDigest)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectCapturedProcedureRun': {
      // `versionId` names the exact eligible version the editor chose instead of the latest (Issue #66, S31); `null` for the latest.
      // `scope` (Issue #423, S77 deferred item a) asks for the steps on a 当前选区 instead of the version's slot; absent or `null` for the slot.
      const input = requireInputWithOptional(value.input, ['bookId', 'procedureId', 'versionId'], ['scope'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.procedureId) || (input.versionId !== null && !validUuid(input.versionId)) ||
          !optionalOrNull(input, 'scope', (scope) => scope === 'selection')) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 自定义分析维度 (Issue #922, slice 7f): the house's dimensions, or one Book's 自定义 tab; a title and a template bounded by the
    // document's own rules, which the store checks again; a version by its identity; a Book's Task of one dimension.
    case 'inspectCustomAnalysisDimensions': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (input.bookId !== null && !validUuid(input.bookId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveCustomAnalysisDimension': {
      const input = requireInput(value.input, ['dimensionId', 'title', 'questionTemplate'], tentativeId);
      if ((input.dimensionId !== null && !validUuid(input.dimensionId)) || !isBoundedString(input.title, 160) ||
          !isBoundedString(input.questionTemplate, 1600)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'enableCustomAnalysisDimension':
    case 'stopCustomAnalysisDimension': {
      const input = requireInput(value.input, ['versionId'], tentativeId);
      if (!validUuid(input.versionId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareCustomAnalysis': {
      // `update` is null for the dimension's first Run on the Book, and otherwise one of the baseline's three update modes, with a
      // block range exactly for 重新分析所选范围 — the same shape `prepareBaselineAnalysis` carries, with no goal: the store derives it.
      // `from` (Issue #931): the Task a 同类型重做, 重新准备 or 重新确认 prepares again, and which of the three.
      const input = requireInputWithOptional(value.input, ['bookId', 'dimensionId', 'update'], ['from'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.dimensionId) || !optionalOrNull(input, 'from', (from) => isRecord(from) &&
          hasExactKeys(from, ['taskIntentId', 'purpose']) && validUuid(from.taskIntentId) &&
          CUSTOM_ANALYSIS_PREPARATION_PURPOSES.includes(from.purpose as CustomAnalysisPreparationPurpose))) throw new ProtocolError(tentativeId);
      const update = input.update;
      if (update === null) break;
      if (!isRecord(update) || !hasExactKeys(update, ['mode', 'selectedRange']) ||
          !BASELINE_ANALYSIS_UPDATE_MODES.includes(update.mode as BaselineAnalysisUpdateMode)) {
        throw new ProtocolError(tentativeId);
      }
      const range = update.selectedRange;
      const validRange = isRecord(range) && hasExactKeys(range, ['startPosition', 'endPosition']) &&
        isSafeInteger(range.startPosition, 1) && isSafeInteger(range.endPosition, 1) && range.endPosition >= range.startPosition;
      if ((update.mode === 'reanalyze-range') !== validRange || (update.mode !== 'reanalyze-range' && range !== null)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectCapturedProcedureApplicability': {
      // The house's enabled procedures as each applies to the route's Book (Issue #66, S31b) — or to a 当前选区 of it (Issue #423).
      const input = requireInputWithOptional(value.input, ['bookId'], ['scope'], tentativeId);
      if (!validUuid(input.bookId) || !optionalOrNull(input, 'scope', (scope) => scope === 'selection')) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveDeveloperProposal': {
      const input = requireInput(value.input, ['proposalId', 'title', 'missingCapability', 'affectedProcedure', 'direction', 'pluginCandidate'], tentativeId);
      if ((input.proposalId !== null && !validUuid(input.proposalId)) || !isBoundedString(input.title, 1024) ||
          !isBoundedString(input.missingCapability, 32768) || !isBoundedString(input.affectedProcedure, 32768, true) ||
          !isBoundedString(input.direction, 32768, true) || !isBoundedString(input.pluginCandidate, 32768, true)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'writeDeveloperProposalFile': {
      const input = requireInput(value.input, ['proposalVersionId', 'destination'], tentativeId);
      if (!validUuid(input.proposalVersionId) || !isBoundedString(input.destination, 4096)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'authorizeReviewRun': {
      // One exact plan digest per Task-backed category; a Run of the leads alone approves none.
      const input = requireInput(value.input, ['bookId', 'reviewRunId', 'planDigests'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId) || !Array.isArray(input.planDigests) ||
          !input.planDigests.every((entry) => isRecord(entry) && hasExactKeys(entry, ['categoryId', 'planEnvelopeDigest']) &&
            isBoundedString(entry.planEnvelopeDigest, 64) && HEX_DIGEST_PATTERN.test(entry.planEnvelopeDigest)) ||
          !validReviewCategoryIds(input.planDigests.map((entry: Record<string, unknown>) => entry.categoryId), 0)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'generateReviewSynthesis': {
      const input = requireInputWithOptional(value.input, ['bookId', 'reviewRunId', 'clientCommandId'], ['executionConfig', 'rememberedChoice'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId) || !validUuid(input.clientCommandId) ||
          (input.executionConfig !== undefined && !validRuntimeExecutionConfig(input.executionConfig)) ||
          (input.rememberedChoice !== undefined && typeof input.rememberedChoice !== 'boolean')) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectNativeWebSwitch': {
      const input = requireInputWithOptional(value.input, ['bookId', 'runRecordId'], ['fromStep'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.runRecordId) ||
          (input.fromStep !== undefined && !(Number.isSafeInteger(input.fromStep) && (input.fromStep as number) >= 0))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'switchFailedNativeWeb': {
      const input = requireInput(value.input, ['bookId', 'runRecordId', 'ability', 'digest', 'clientCommandId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.runRecordId) || !validUuid(input.clientCommandId) || (input.ability !== 'search' && input.ability !== 'read') ||
          !isBoundedString(input.digest, 64) || !HEX_DIGEST_PATTERN.test(input.digest)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'continueReviewRun':
    case 'cancelReviewRun':
    case 'generateReviewReport': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'recordReviewFindingDisposition': {
      const input = requireInput(value.input, ['bookId', 'reviewRunId', 'findingId', 'disposition', 'reason'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.reviewRunId) ||
          !isBoundedString(input.findingId, 28) || !REVIEW_FINDING_ID_PATTERN.test(input.findingId) ||
          input.disposition !== 'ignored' || !validReviewFindingReason(input.reason)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectReviewFindingOfMark': {
      const input = requireInput(value.input, ['bookId', 'markId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.markId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareNewBookReview': {
      const input = requireInputWithOptional(
        value.input,
        ['draftId', 'expectedDraftVersion', 'target', 'acceptDegradation', 'textBoxDisposition'],
        ['trackedChanges', 'structure'],
        tentativeId,
      );
      const target = input.target;
      const validTarget = isRecord(target) && (
        (target.kind === 'new-book' && hasExactKeys(target, ['kind', 'choiceId', 'confirmedTitle']) &&
          (target.choiceId === 'new-book' || target.choiceId === 'new-book-distinct-intended-work') &&
          isBoundedString(target.confirmedTitle, 180)) ||
        (target.kind === 'existing-book' && hasExactKeys(target, ['kind', 'bookId', 'relationship']) &&
          isBoundedString(target.bookId, 36) && UUID_PATTERN.test(target.bookId) &&
          target.relationship === 'first-manuscript')
      );
      if (
        !isBoundedString(input.draftId, 36) ||
        !UUID_PATTERN.test(input.draftId) ||
        !isSafeInteger(input.expectedDraftVersion, 1) ||
        !validTarget ||
        typeof input.acceptDegradation !== 'boolean' ||
        (input.textBoxDisposition !== 'retain' && input.textBoxDisposition !== 'merge') ||
        (input.trackedChanges !== undefined && !(isRecord(input.trackedChanges) &&
          hasExactKeys(input.trackedChanges, ['mode', 'learnFromEdits', 'acceptedBaselineConfirmed']) &&
          typeof input.trackedChanges.learnFromEdits === 'boolean' &&
          (input.trackedChanges.mode === 'suggestions' && input.trackedChanges.acceptedBaselineConfirmed === false ||
            input.trackedChanges.mode === 'accepted-baseline' && input.trackedChanges.acceptedBaselineConfirmed === true))) ||
        (input.structure !== undefined && !validStructureChoice(input.structure))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'commitNewBookImport': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion', 'reviewDigest', 'commitId'], tentativeId);
      if (
        !isBoundedString(input.draftId, 36) ||
        !UUID_PATTERN.test(input.draftId) ||
        !isSafeInteger(input.expectedDraftVersion, 1) ||
        !isBoundedString(input.reviewDigest, 64) ||
        !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
        !isBoundedString(input.commitId, 36) ||
        !UUID_PATTERN.test(input.commitId)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareSourceImportReview': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion', 'target'], tentativeId);
      const target = input.target;
      const validTarget = isRecord(target) && (
        (target.kind === 'new-book' &&
          hasExactKeys(target, ['kind', 'choiceId', 'confirmedTitle', 'relationship']) &&
          (target.choiceId === 'new-book' || target.choiceId === 'new-book-distinct-intended-work') &&
          isBoundedString(target.confirmedTitle, 180) && target.relationship === 'source-only') ||
        (target.kind === 'existing-book' &&
          hasExactKeys(target, ['kind', 'bookId', 'relationship', 'reuseSourceVersionId']) &&
          isBoundedString(target.bookId, 36) && UUID_PATTERN.test(target.bookId) &&
          target.relationship === 'source-only' &&
          (target.reuseSourceVersionId === null ||
            (isBoundedString(target.reuseSourceVersionId, 36) && UUID_PATTERN.test(target.reuseSourceVersionId))))
      );
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1) || !validTarget) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'commitSourceImport': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion', 'reviewDigest', 'commitId'], tentativeId);
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1) ||
          !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
          !isBoundedString(input.commitId, 36) || !UUID_PATTERN.test(input.commitId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareManuscriptReimport': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion', 'target'], tentativeId);
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1) || !isRecord(input.target) ||
          !hasExactKeys(input.target, ['kind', 'bookId', 'relationship', 'lineage', 'reuseSourceVersionId'])) {
        throw new ProtocolError(tentativeId);
      }
      const target = input.target;
      if (target.kind !== 'existing-book' || target.relationship !== 'reimport' ||
          !isBoundedString(target.bookId, 36) || !UUID_PATTERN.test(target.bookId) ||
          !(target.reuseSourceVersionId === null ||
            (isBoundedString(target.reuseSourceVersionId, 36) && UUID_PATTERN.test(target.reuseSourceVersionId))) ||
          !isRecord(target.lineage)) throw new ProtocolError(tentativeId);
      const lineage = target.lineage;
      const validLineage =
        (lineage.kind === 'unconfirmed' && hasExactKeys(lineage, ['kind'])) ||
        (lineage.kind === 'verified-source-version' && hasExactKeys(lineage, ['kind', 'sourceVersionId']) &&
          isBoundedString(lineage.sourceVersionId, 36) && UUID_PATTERN.test(lineage.sourceVersionId));
      if (!validLineage) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getReimportMappingPage': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion', 'after'], tentativeId);
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1) ||
          !(input.after === null || isSafeInteger(input.after))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getReimportLineageSourceVersionPage': {
      const input = requireInput(value.input, ['bookId', 'after'], tentativeId);
      if (!isBoundedString(input.bookId, 36) || !UUID_PATTERN.test(input.bookId) ||
          !(input.after === null ||
            (isBoundedString(input.after, 36) && UUID_PATTERN.test(input.after)))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'acceptReimportDegradation': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion'], tentativeId);
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1)) throw new ProtocolError(tentativeId);
      break;
    }
    // One row of the chapter-level comparison and one of the four verbs (Issue #412, S63).
    case 'resolveReimportMapping': {
      const input = requireInput(value.input, ['draftId', 'expectedDraftVersion', 'groupId', 'verb'], tentativeId);
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1) ||
          !isBoundedString(input.groupId, 36) || !UUID_PATTERN.test(input.groupId) ||
          !['split', 'rewrite', 'delete', 'merge'].includes(input.verb as string)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'resolveAcknowledgedManuscriptReimportReplay':
    case 'commitManuscriptReimport': {
      const input = requireInputWithOptional(value.input, ['draftId', 'expectedDraftVersion', 'reviewDigest', 'commitId'], ['acceptDegradation'], tentativeId);
      if (input.acceptDegradation !== undefined && typeof input.acceptDegradation !== 'boolean') throw new ProtocolError(tentativeId);
      if (!isBoundedString(input.draftId, 36) || !UUID_PATTERN.test(input.draftId) ||
          !isSafeInteger(input.expectedDraftVersion, 1) ||
          !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
          !isBoundedString(input.commitId, 36) || !UUID_PATTERN.test(input.commitId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'acknowledgeImportCompletion': {
      const input = requireInput(value.input, ['commitId'], tentativeId);
      if (!isBoundedString(input.commitId, 36) || !UUID_PATTERN.test(input.commitId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'getManuscriptWindow': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'cursor'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !(input.cursor === null || isBoundedString(input.cursor, 1_024))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'readManuscriptImageChunk': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'sourceVersionId', 'ordinal', 'offset'], tentativeId);
      if (![input.manuscriptId, input.branchId, input.sourceVersionId].every((id) => typeof id === 'string' && UUID_PATTERN.test(id)) ||
        !Number.isSafeInteger(input.ordinal) || Number(input.ordinal) < 0 || Number(input.ordinal) >= 100000 ||
        !Number.isSafeInteger(input.offset) || Number(input.offset) < 0 || Number(input.offset) >= 64 * 1024 * 1024) throw new ProtocolError(tentativeId);
      break;
    }
    case 'recordManuscriptEntryPosition': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'blockId', 'grapheme'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.blockId, 28) ||
        !/^blk_[0-9a-f]{24}$/.test(input.blockId) ||
        !isSafeInteger(input.grapheme, 0)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'createEditorialMark': {
      const input = requireInput(
        value.input,
        [
          'manuscriptId', 'branchId', 'windowStartBlockId', 'clientMarkId', 'baseRevisionId', 'expectedJournalSequence',
          'blockId', 'baseBlockDigest', 'fromGrapheme', 'toGrapheme', 'selectedText', 'kind', 'highlightColor', 'body',
          'proposedText', 'rationale',
        ],
        tentativeId,
      );
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.clientMarkId, 36) || !UUID_PATTERN.test(input.clientMarkId) ||
        !isBoundedString(input.baseRevisionId, 36) || !UUID_PATTERN.test(input.baseRevisionId) ||
        !isSafeInteger(input.expectedJournalSequence, 0) ||
        !isBoundedString(input.blockId, 28) || !MARK_BLOCK_PATTERN.test(input.blockId) ||
        !isBoundedString(input.baseBlockDigest, 64) || !/^[0-9a-f]{64}$/.test(input.baseBlockDigest) ||
        !isSafeInteger(input.fromGrapheme, 0) || !isSafeInteger(input.toGrapheme, 1) ||
        !isBoundedString(input.selectedText, MAX_BLOCK_CODE_UNITS) ||
        !validMarkKind(input.kind) ||
        !validHighlightColor(input.highlightColor) ||
        !isBoundedString(input.body, MAX_MARK_BODY_CODE_UNITS, true) ||
        !(input.proposedText === null || isBoundedString(input.proposedText, MAX_MARK_BODY_CODE_UNITS, true)) ||
        !(input.rationale === null || isBoundedString(input.rationale, MAX_MARK_BODY_CODE_UNITS, true))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'getEditorialMarkCard': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'markId'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) || !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) || !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'updateEditorialMark': {
      const input = requireInput(
        value.input,
        ['manuscriptId', 'branchId', 'windowStartBlockId', 'markId', 'action', 'body', 'highlightColor', 'status', 'targetKind', 'proposedText', 'rationale'],
        tentativeId,
      );
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId) ||
        !(typeof input.action === 'string' && ['edit-body', 'recolor', 'set-status', 'reply', 'remove', 'convert', 'apply-inline-revision', 'revert-inline-revision'].includes(input.action)) ||
        !(input.body === null || isBoundedString(input.body, MAX_MARK_BODY_CODE_UNITS, true)) ||
        !validHighlightColor(input.highlightColor) ||
        !(input.status === null || input.status === 'open' || input.status === 'resolved') ||
        !(input.targetKind === null || validMarkKind(input.targetKind)) ||
        !(input.proposedText === null || isBoundedString(input.proposedText, MAX_MARK_BODY_CODE_UNITS, true)) ||
        !(input.rationale === null || isBoundedString(input.rationale, MAX_MARK_BODY_CODE_UNITS, true))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'recordChangeSuggestionDecision': {
      const input = requireInput(
        value.input,
        ['manuscriptId', 'branchId', 'windowStartBlockId', 'markId', 'clientDecisionId', 'disposition', 'editedText', 'reason'],
        tentativeId,
      );
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId) ||
        !isBoundedString(input.clientDecisionId, 36) || !UUID_PATTERN.test(input.clientDecisionId) ||
        !(input.disposition === 'rejected' || input.disposition === 'accepted-with-edit' || input.disposition === 'withdrawn') ||
        !(input.editedText === null || isBoundedString(input.editedText, MAX_MARK_BODY_CODE_UNITS, true)) ||
        !(input.reason === null || isBoundedString(input.reason, MAX_MARK_BODY_CODE_UNITS))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'applyChangeSuggestion': {
      const input = requireInput(
        value.input,
        ['manuscriptId', 'branchId', 'windowStartBlockId', 'markId', 'clientEffectId', 'interaction', 'editedText', 'reason'],
        tentativeId,
      );
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId) ||
        !isBoundedString(input.clientEffectId, 36) || !UUID_PATTERN.test(input.clientEffectId) ||
        !(input.interaction === 'accept-and-apply' || input.interaction === 'accept-edited-and-apply' || input.interaction === 'apply-recorded-decision') ||
        !(input.editedText === null || isBoundedString(input.editedText, MAX_MARK_BODY_CODE_UNITS, true)) ||
        !(input.reason === null || isBoundedString(input.reason, MAX_MARK_BODY_CODE_UNITS))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'applyChangeSuggestionBatch': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'windowStartBlockId', 'markIds', 'clientEffectId'], tentativeId);
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.clientEffectId, 36) || !UUID_PATTERN.test(input.clientEffectId) ||
        !Array.isArray(input.markIds) || input.markIds.length === 0 || input.markIds.length > 500 ||
        !input.markIds.every((markId) => isBoundedString(markId, 36) && UUID_PATTERN.test(markId))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'reverseAppliedChangeSuggestion': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'windowStartBlockId', 'markId', 'clientEffectId'], tentativeId);
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId) ||
        !isBoundedString(input.clientEffectId, 36) || !UUID_PATTERN.test(input.clientEffectId)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'getManuscriptRail': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) || !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) || !UUID_PATTERN.test(input.branchId)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'findPendingMark': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'from', 'direction', 'categories', 'models'], tentativeId);
      const from = input.from;
      if (
        !isBoundedString(input.manuscriptId, 36) || !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) || !UUID_PATTERN.test(input.branchId) ||
        !isRecord(from) || !hasExactKeys(from, ['blockId', 'grapheme', 'markId']) ||
        !isBoundedString(from.blockId, 28) || !MARK_BLOCK_PATTERN.test(from.blockId) || !isSafeInteger(from.grapheme, -1) ||
        !(from.markId === null || (isBoundedString(from.markId, 36) && UUID_PATTERN.test(from.markId))) ||
        (input.direction !== 'next' && input.direction !== 'previous') ||
        !Array.isArray(input.categories) || input.categories.length > 16 ||
        !input.categories.every((key) => typeof key === 'string' && Object.hasOwn(EDITORIAL_MARK_CATEGORIES, key)) ||
        !Array.isArray(input.models) || input.models.length > 64 || !input.models.every((model) => isBoundedString(model, 256))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectProposalWorkspace':
    case 'saveProposalDecisionDraft':
    case 'batchProposalDecisionDraft':
    case 'recordProposalDecision': {
      const common = ['manuscriptId', 'branchId', 'resultId', ...((value.input !== null && typeof value.input === 'object' && !Array.isArray(value.input) && 'offset' in value.input) ? ['offset'] : [])];
      const extras = value.op === 'saveProposalDecisionDraft' ? ['markIds', 'disposition', 'atomicGroupId', 'expectedScopeDigest']
        : value.op === 'batchProposalDecisionDraft' ? ['scope', 'markIds', 'chapterBlockId', 'changeType', 'review', 'disposition', 'confirmDigest']
          : value.op === 'recordProposalDecision' ? ['expectedScopeDigest', 'clientDecisionId'] : [];
      const input = requireInput(value.input, [...common, ...extras, ...((value.input !== null && typeof value.input === 'object' && !Array.isArray(value.input)) && 'returnPosition' in value.input ? ['returnPosition'] : [])], tentativeId);
      const uuid = (v: unknown): boolean => typeof v === 'string' && UUID_PATTERN.test(v);
      const nullableUuid = (v: unknown): boolean => v === null || uuid(v);
      const digest = (v: unknown): boolean => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
      const disposition = (v: unknown): boolean => v === 'accepted' || v === 'rejected' || v === 'deferred';
      const review = (v: unknown): boolean => v === 'all' || v === 'unreviewed' || v === 'reviewed' || v === 'stale' || v === 'conflicting';
      const changeType = (v: unknown): boolean => v === null || v === 'replace' || v === 'insert' || v === 'delete';
      if ((input.offset !== undefined && (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0 || Number(input.offset) > 10000)) || !uuid(input.manuscriptId) || !uuid(input.branchId) || !nullableUuid(input.resultId)) throw new ProtocolError(tentativeId);
      if (input.returnPosition !== undefined && input.returnPosition !== null) {
        const pos = requireInput(input.returnPosition, ['blockId', 'activeMarkId', 'comparison', 'review', 'chapterBlockId', 'changeType', 'expanded'], tentativeId);
        if (!(pos.blockId === null || (typeof pos.blockId === 'string' && MARK_BLOCK_PATTERN.test(pos.blockId))) || !nullableUuid(pos.activeMarkId) ||
          !(pos.comparison === 'inline' || pos.comparison === 'side-by-side') || !review(pos.review) ||
          !(pos.chapterBlockId === null || (typeof pos.chapterBlockId === 'string' && MARK_BLOCK_PATTERN.test(pos.chapterBlockId))) || !changeType(pos.changeType) || typeof pos.expanded !== 'boolean') throw new ProtocolError(tentativeId);
      }
      if (value.op === 'saveProposalDecisionDraft' || value.op === 'batchProposalDecisionDraft') {
        if (!Array.isArray(input.markIds) || input.markIds.length > 10000 || !input.markIds.every(uuid) || new Set(input.markIds).size !== input.markIds.length ||
          !(disposition(input.disposition) || (value.op === 'saveProposalDecisionDraft' && input.disposition === null))) throw new ProtocolError(tentativeId);
      }
      if (value.op === 'saveProposalDecisionDraft' && (!nullableUuid(input.atomicGroupId) || !digest(input.expectedScopeDigest))) throw new ProtocolError(tentativeId);
      if (value.op === 'recordProposalDecision' && (!uuid(input.clientDecisionId) || !digest(input.expectedScopeDigest))) throw new ProtocolError(tentativeId);
      if (value.op === 'batchProposalDecisionDraft' &&
        (!(input.scope === 'selection' || input.scope === 'chapter' || input.scope === 'change-type' || input.scope === 'filter') || !review(input.review) || !changeType(input.changeType) ||
          !(input.chapterBlockId === null || (typeof input.chapterBlockId === 'string' && MARK_BLOCK_PATTERN.test(input.chapterBlockId))) || !(input.confirmDigest === null || digest(input.confirmDigest)))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectApplyReceipt': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'clientEffectId', 'recovery'], tentativeId);
      if (![input.manuscriptId, input.branchId, input.clientEffectId].every((v) => typeof v === 'string' && UUID_PATTERN.test(v)) ||
        !(input.recovery === 'settled' || input.recovery === 'confirming' || input.recovery === 'unresolved' || input.recovery === 'recheck')) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareReverseApply': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'markId'], tentativeId);
      if (![input.manuscriptId, input.branchId, input.markId].every((v) => typeof v === 'string' && UUID_PATTERN.test(v))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getManuscriptApplyOutcome': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'clientEffectId'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) || !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) || !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.clientEffectId, 36) || !UUID_PATTERN.test(input.clientEffectId)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 稿件冲突 (Issue #57). Every operation names its 修改建议 within one manuscript; the two records are bound
    // to the basis digest the read answered. A draft is one entry per unit of the comparison — a resolution,
    // or `null` for a unit that needs none, and the editor's words exactly for an edited one — and whether
    // it fits this conflict's units is the store's to decide.
    case 'inspectProposalConflict': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'markId'], tentativeId);
      if (!validUuid(input.manuscriptId) || !validUuid(input.branchId) || !validUuid(input.markId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveProposalConflictDraft': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'markId', 'basisDigest', 'units'], tentativeId);
      if (
        !validUuid(input.manuscriptId) || !validUuid(input.branchId) || !validUuid(input.markId) ||
        !isBoundedString(input.basisDigest, 64) || !HEX_DIGEST_PATTERN.test(input.basisDigest) ||
        !Array.isArray(input.units) || input.units.length === 0 || input.units.length > MAX_PROPOSAL_CONFLICT_UNITS ||
        !input.units.every(validConflictUnitResolution)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'resolveProposalConflict': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'markId', 'basisDigest', 'outcome', 'draftOrdinal'], tentativeId);
      if (
        !validUuid(input.manuscriptId) || !validUuid(input.branchId) || !validUuid(input.markId) ||
        !isBoundedString(input.basisDigest, 64) || !HEX_DIGEST_PATTERN.test(input.basisDigest) ||
        (input.outcome !== 'keep-current' && input.outcome !== 'defer' && input.outcome !== 'new-version') ||
        (input.outcome === 'new-version' ? !isSafeInteger(input.draftOrdinal, 1) : input.draftOrdinal !== null)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 不说明 or 改原因 after a decision (Issue #61, S26a): the decision, how many entries the editor saw, and the action's own
    // shape — no reason with 不说明, a reason and where it came from with 改原因.
    case 'recordProposalDecisionFeedback': {
      const input = requireInput(
        value.input,
        ['manuscriptId', 'branchId', 'windowStartBlockId', 'markId', 'decisionId', 'expectedFeedback', 'action', 'reason', 'reasonSource'],
        tentativeId,
      );
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId) ||
        !isBoundedString(input.decisionId, 36) || !UUID_PATTERN.test(input.decisionId) ||
        !Number.isSafeInteger(input.expectedFeedback) || (input.expectedFeedback as number) < 0 ||
        !(input.action === 'dismiss'
          ? input.reason === null && input.reasonSource === null
          : input.action === 'revise' && isBoundedString(input.reason, MAX_MARK_BODY_CODE_UNITS) &&
            (input.reasonSource === 'suggested' || input.reasonSource === 'free-text'))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'recordProposalDecisionReason': {
      const input = requireInput(
        value.input,
        ['manuscriptId', 'branchId', 'windowStartBlockId', 'markId', 'decisionId', 'reason', 'reasonSource'],
        tentativeId,
      );
      if (
        !validMarkBinding(input) ||
        !isBoundedString(input.markId, 36) || !UUID_PATTERN.test(input.markId) ||
        !isBoundedString(input.decisionId, 36) || !UUID_PATTERN.test(input.decisionId) ||
        !isBoundedString(input.reason, MAX_MARK_BODY_CODE_UNITS) ||
        !(input.reasonSource === 'suggested' || input.reasonSource === 'free-text')
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // J-02's Edit Journal write-failure injection (Issue #951, T0-1): only the mode; the service refuses it outside the armed launch.
    case 'setEditJournalFault': {
      const input = requireInput(value.input, ['mode'], tentativeId);
      if (input.mode !== 'off' && input.mode !== 'fail-next' && input.mode !== 'fail-all') throw new ProtocolError(tentativeId);
      break;
    }
    case 'flushJournalEdit': {
      const input = requireInputWithOptional(
        value.input,
        [
          'clientEditId',
          'manuscriptId',
          'branchId',
          'baseRevisionId',
          'blockId',
          'windowStartBlockId',
          'baseBlockDigest',
          'expectedJournalSequence',
          'fromGrapheme',
          'toGrapheme',
          'insertText',
        ],
        ['structure', 'editorRevision'],
        tentativeId,
      );
      // Protocol 181 (Issue #1175): Enter's split names the new paragraph; Backspace's merge names the paragraph it takes in.
      const tracking = input.editorRevision;
      if (tracking !== undefined && !(isRecord(tracking) && hasExactKeys(tracking, ['sessionId', 'autoApply']) &&
        validUuid(tracking.sessionId) && typeof tracking.autoApply === 'boolean' && input.structure === undefined)) throw new ProtocolError(tentativeId);
      const structure = input.structure;
      if (structure !== undefined && !(isRecord(structure) && (
        (structure.kind === 'split' && hasExactKeys(structure, ['kind', 'newBlockId']) && isBoundedString(structure.newBlockId, 28) &&
          /^blk_[0-9a-f]{24}$/.test(structure.newBlockId)) ||
        (structure.kind === 'style' && hasExactKeys(structure, ['kind', 'blockKind', 'level']) &&
          ((structure.blockKind === 'paragraph' && structure.level === null) || (structure.blockKind === 'title' && structure.level === 1) ||
            (structure.blockKind === 'heading' && Number.isSafeInteger(structure.level) && Number(structure.level) >= 1 && Number(structure.level) <= 6))) ||
        (structure.kind === 'merge' && hasExactKeys(structure, ['kind', 'mergedBlockId', 'mergedBlockDigest']) &&
          isBoundedString(structure.mergedBlockId, 28) && /^blk_[0-9a-f]{24}$/.test(structure.mergedBlockId) &&
          isBoundedString(structure.mergedBlockDigest, 64) && HEX_DIGEST_PATTERN.test(structure.mergedBlockDigest))))) {
        throw new ProtocolError(tentativeId);
      }
      if (
        !isBoundedString(input.clientEditId, 36) ||
        !UUID_PATTERN.test(input.clientEditId) ||
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.baseRevisionId, 36) ||
        !UUID_PATTERN.test(input.baseRevisionId) ||
        !isBoundedString(input.blockId, 28) ||
        !/^blk_[0-9a-f]{24}$/.test(input.blockId) ||
        !isBoundedString(input.windowStartBlockId, 28) ||
        !/^blk_[0-9a-f]{24}$/.test(input.windowStartBlockId) ||
        !isBoundedString(input.baseBlockDigest, 64) ||
        !HEX_DIGEST_PATTERN.test(input.baseBlockDigest) ||
        !isSafeInteger(input.expectedJournalSequence) ||
        !isSafeInteger(input.fromGrapheme) ||
        !isSafeInteger(input.toGrapheme) ||
        input.toGrapheme < input.fromGrapheme ||
        !isBoundedString(input.insertText, MAX_EDIT_CODE_UNITS, true)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'getManuscriptWindowAt': {
      const input = requireInputWithOptional(value.input, ['manuscriptId', 'branchId', 'target'], ['marks'], tentativeId);
      const marks = input.marks;
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !isRecord(input.target) ||
        // A later page of the window's marks (Issue #1604): an ordinal of the window's order and the digest the window named.
        (marks !== undefined && !(isRecord(marks) && hasExactKeys(marks, ['afterOrdinal', 'digest']) && isSafeInteger(marks.afterOrdinal) &&
          isBoundedString(marks.digest, 64) && HEX_DIGEST_PATTERN.test(marks.digest)))
      ) {
        throw new ProtocolError(tentativeId);
      }
      const target = input.target;
      if (
        (target.kind === 'start' && hasExactKeys(target, ['kind'])) ||
        (target.kind === 'cursor' &&
          hasExactKeys(target, ['kind', 'cursor']) &&
          isBoundedString(target.cursor, 1_024)) ||
        (target.kind === 'block' &&
          hasExactKeys(target, ['kind', 'blockId']) &&
          isBoundedString(target.blockId, 28) &&
          /^blk_[0-9a-f]{24}$/.test(target.blockId)) ||
        (target.kind === 'window-start' &&
          hasExactKeys(target, ['kind', 'blockId']) &&
          isBoundedString(target.blockId, 28) &&
          /^blk_[0-9a-f]{24}$/.test(target.blockId)) ||
        (target.kind === 'character' &&
          hasExactKeys(target, ['kind', 'character']) &&
          isSafeInteger(target.character)) ||
        (target.kind === 'proportion' &&
          hasExactKeys(target, ['kind', 'proportion']) &&
          typeof target.proportion === 'number' &&
          Number.isFinite(target.proportion) &&
          target.proportion >= 0 &&
          target.proportion <= 1)
      ) {
        break;
      }
      throw new ProtocolError(tentativeId);
    }
    case 'getOutline': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'cursor'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !(input.cursor === null || isBoundedString(input.cursor, 1_024))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'startSearch': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'query'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.query, 256)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'pollServiceJob':
    case 'cancelServiceJob': {
      const input = requireInput(value.input, ['jobId'], tentativeId);
      if (!isBoundedString(input.jobId, 36) || !UUID_PATTERN.test(input.jobId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'getSearchResults': {
      const input = requireInput(value.input, ['searchId', 'cursor'], tentativeId);
      if (
        !isBoundedString(input.searchId, 36) ||
        !UUID_PATTERN.test(input.searchId) ||
        !(input.cursor === null || isBoundedString(input.cursor, 1_024))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareReplacement': {
      const input = requireInput(value.input, ['searchId', 'replacement', 'excludedMatchIds'], tentativeId);
      if (
        !isBoundedString(input.searchId, 36) ||
        !UUID_PATTERN.test(input.searchId) ||
        !isBoundedString(input.replacement, 1_024, true) ||
        !Array.isArray(input.excludedMatchIds) ||
        input.excludedMatchIds.length > MAX_REPLACEMENT_EXCLUSIONS ||
        !input.excludedMatchIds.every((id) => isBoundedString(id, 28) && /^hit_[0-9a-f]{24}$/.test(id))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'freezeReplacement': {
      const input = requireInput(value.input, ['previewId', 'excludedMatchIds'], tentativeId);
      if (
        !isBoundedString(input.previewId, 36) ||
        !UUID_PATTERN.test(input.previewId) ||
        !Array.isArray(input.excludedMatchIds) ||
        input.excludedMatchIds.length > MAX_REPLACEMENT_EXCLUSIONS ||
        !input.excludedMatchIds.every((id) => isBoundedString(id, 28) && /^hit_[0-9a-f]{24}$/.test(id))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'commitReplacementRevisions': {
      const input = requireInput(value.input, ['previewId', 'windowStartBlockId'], tentativeId);
      if (!isBoundedString(input.previewId, 36) || !UUID_PATTERN.test(input.previewId) ||
          !isBoundedString(input.windowStartBlockId, 28) || !MARK_BLOCK_PATTERN.test(input.windowStartBlockId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'dismissReplacementPreview':
    case 'startReplacementCommit':
    case 'commitReplacement': {
      const input = requireInput(value.input, ['previewId'], tentativeId);
      if (!isBoundedString(input.previewId, 36) || !UUID_PATTERN.test(input.previewId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'saveMilestone': {
      // A frozen purpose carries no words of its own; 自行输入 carries the editor's words (Issue #414).
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'label', 'purposeKind', 'purpose', 'note'], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.label, 80) ||
        !MILESTONE_PURPOSE_KINDS.includes(input.purposeKind as MilestonePurposeKind) ||
        (input.purposeKind === 'custom' ? !isBoundedString(input.purpose, MAX_MILESTONE_PURPOSE_CODE_UNITS) : input.purpose !== null) ||
        !isBoundedString(input.note, 500, true)
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // ⑥ 交付物 · 发稿 (Issue #414). The milestone is named by its identity within the route's Book; whether
    // it is one of that Book's is the store's to decide. 发稿范围 and 依据 are required and bounded here
    // exactly as the store bounds them.
    case 'inspectDeliverables': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (!validUuid(input.bookId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'listBookVersions':
    case 'viewBookVersion':
    case 'restoreBookVersion': {
      const keys = op === 'restoreBookVersion' ? ['revisionId', 'expectedBase', 'expectedDigest'] : op === 'viewBookVersion' ? ['revisionId', 'cursor'] : ['offset'];
      const input = requireInput(value.input, ['bookId', 'manuscriptId', 'branchId', ...keys], tentativeId);
      if (![input.bookId, input.manuscriptId, input.branchId].every(validUuid) || (op !== 'listBookVersions' && !validUuid(input.revisionId)) ||
        (op === 'restoreBookVersion' && (!validUuid(input.expectedBase) || typeof input.expectedDigest !== 'string' || !HEX_DIGEST_PATTERN.test(input.expectedDigest))) ||
        (op === 'listBookVersions' && !isSafeInteger(input.offset)) || (op === 'viewBookVersion' && !(input.cursor === null || isBoundedString(input.cursor, 1024)))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'designatePublicationVersion': {
      const input = requireInput(value.input, ['bookId', 'milestoneId', 'scope', 'basis'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.milestoneId) ||
          !validPublicationText(input.scope, MAX_PUBLICATION_SCOPE_CHARACTERS) ||
          !validPublicationText(input.basis, MAX_PUBLICATION_BASIS_CHARACTERS)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // 交付 · 生产文档 (Issue #415). A house type by its identity, a material and a document by theirs, all within
    // the route's Book; whether they are that Book's is the store's to decide.
    // 就这段提问… (Issue #52, S17a): the route's Book, the exact span as a mark names one, and the question within its bound;
    // the dialogue's actions name the dialogue and the attempt the editor sees, a read the fragments it has shown.
    case 'askAboutSelection': {
      const input = requireInput(value.input, ['bookId', 'selection', 'question'], tentativeId);
      if (!validUuid(input.bookId) || input.selection === null || !validSelection(input.selection) ||
          !isBoundedString(input.question, 4 * MAX_DIALOGUE_QUESTION_CHARACTERS)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectGlobalAgentDialogue': {
      const input = requireInput(value.input, ['dialogueId'], tentativeId);
      if (!validUuid(input.dialogueId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'stopGlobalAgentAnswer':
    case 'continueGlobalAgentAnswer':
    case 'regenerateGlobalAgentAnswer': {
      const input = requireInputWithOptional(value.input, ['dialogueId', 'attemptId'], ['disclosureSha256', 'sources'], tentativeId);
      if (!validUuid(input.dialogueId) || !validUuid(input.attemptId) ||
          input.disclosureSha256 !== undefined && (typeof input.disclosureSha256 !== 'string' || !HEX_DIGEST_PATTERN.test(input.disclosureSha256)) ||
          input.sources !== undefined && !validGlobalAgentPins(input.sources)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'recordLearningSupervision': {
      const input = requireInputWithOptional(value.input, ['operation', 'targets', 'scope', 'text', 'categoryId', 'effect'], ['actionId'], tentativeId);
      if (!validSupervisionInput(input)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareGlobalAgentTurn':
    case 'askGlobalAgent': {
      if (value.op === 'prepareGlobalAgentTurn' && isRecord(value.input) && value.input.kind !== 'ask') {
        const input = requireInputWithOptional(value.input, ['kind', 'dialogueId', 'attemptId'], ['sources'], tentativeId);
        if ((input.kind !== 'continue' && input.kind !== 'regenerate') || !validUuid(input.dialogueId) || !validUuid(input.attemptId) ||
            input.sources !== undefined && !validGlobalAgentPins(input.sources)) throw new ProtocolError(tentativeId);
        break;
      }
      const input = value.op === 'prepareGlobalAgentTurn' ? requireInputWithOptional(value.input, ['kind', 'question', 'sources'], ['scope'], tentativeId)
        : requireInputWithOptional(value.input, ['question', 'sources'], ['disclosureSha256', 'scope'], tentativeId);
      if (value.op === 'prepareGlobalAgentTurn' && input.kind !== 'ask' ||
          input.disclosureSha256 !== undefined && (typeof input.disclosureSha256 !== 'string' || !HEX_DIGEST_PATTERN.test(input.disclosureSha256))) throw new ProtocolError(tentativeId);
      if (!isBoundedString(input.question, MAX_DIALOGUE_QUESTION_CHARACTERS) || !validGlobalAgentPins(input.sources) ||
          !validGlobalAgentScope(input.scope)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectDialogue': {
      const input = requireInput(value.input, ['bookId', 'dialogueId', 'afterFragment'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.dialogueId) || !isSafeInteger(input.afterFragment, 0)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'stopDialogueAnswer':
    case 'continueDialogueAnswer':
    case 'regenerateDialogueAnswer': {
      const input = requireInputWithOptional(value.input, ['bookId', 'dialogueId', 'attemptId'], value.op === 'continueDialogueAnswer' ? ['question'] : value.op === 'stopDialogueAnswer' ? ['cancel'] : [], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.dialogueId) || !validUuid(input.attemptId)) throw new ProtocolError(tentativeId);
      if (input.question !== undefined && !isBoundedString(input.question, MAX_DIALOGUE_QUESTION_CHARACTERS)) throw new ProtocolError(tentativeId);
      if (input.cancel !== undefined && typeof input.cancel !== 'boolean') throw new ProtocolError(tentativeId);
      break;
    }
    case 'convertDialogueToChangeSuggestion': {
      const input = requireInput(value.input, ['bookId', 'dialogueId', 'attemptId', 'proposedText', 'rationale'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.dialogueId) || !validUuid(input.attemptId) ||
          !isBoundedString(input.proposedText, 2 * MAX_DIALOGUE_PROPOSAL_CHARACTERS) || !isBoundedString(input.rationale, 2 * MAX_DIALOGUE_PROPOSAL_CHARACTERS, true)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // Task Intent Drafts (Issue #423, wave 10 slice 7a; #52 S17b): the route's Book; a draft and its version by identity; the goal,
    // the target — the whole Book, or ranges each kept by identity or newly pinned as an exact span a mark names — the intended
    // outcome and the picked 工序 within their bounds; 准备计划's one choice of an existing preparation; an answer by its attempt.
    case 'inspectTaskIntentDrafts': {
      const input = requireInput(value.input, ['bookId', 'draftId'], tentativeId);
      if (!validUuid(input.bookId) || !(input.draftId === null || validUuid(input.draftId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'saveTaskIntentDraft': {
      const input = requireInputWithOptional(value.input, ['bookId', 'draftId', 'expectedOrdinal', 'origin', 'goal', 'target', 'outcomeClass'], ['procedurePin'], tentativeId);
      const target = input.target;
      const validRange = (range: unknown): boolean => isRecord(range) && (
        (hasExactKeys(range, ['kind', 'rangeId']) && range.kind === 'kept' && validUuid(range.rangeId)) ||
        (hasExactKeys(range, ['kind', 'span']) && range.kind === 'new' && range.span !== null && validSelection(range.span)));
      const validTarget = isRecord(target) && ((hasExactKeys(target, ['kind']) && target.kind === 'book') ||
        (hasExactKeys(target, ['kind', 'manuscriptId', 'branchId', 'revisionId']) && target.kind === 'deliverable' && validUuid(target.manuscriptId) && validUuid(target.branchId) && validUuid(target.revisionId)) ||
        (hasExactKeys(target, ['kind', 'ranges']) && target.kind === 'ranges' && Array.isArray(target.ranges) && target.ranges.length >= 1 &&
          target.ranges.length <= MAX_TASK_INTENT_DRAFT_RANGES && target.ranges.every(validRange)));
      const pin = input.procedurePin;
      const validPin = pin === undefined || pin === null ||
        (isRecord(pin) && hasExactKeys(pin, ['procedureId', 'versionId']) && validUuid(pin.procedureId) && validUuid(pin.versionId));
      if (!validUuid(input.bookId) || !(input.draftId === null ? input.expectedOrdinal === null : validUuid(input.draftId) && isSafeInteger(input.expectedOrdinal, 1)) ||
          (input.origin !== 'composer-selection' && input.origin !== 'composer-book' && input.origin !== 'composer-deliverable') || !isBoundedString(input.goal, 4 * MAX_TASK_INTENT_GOAL_LENGTH) ||
          !validTarget || !(input.outcomeClass === null || TASK_INTENT_OUTCOME_CLASSES.includes(input.outcomeClass as never)) || !validPin) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'promoteTaskIntentDraft': {
      const input = requireInputWithOptional(value.input, ['bookId', 'draftId', 'versionId', 'choice'], ['writing'], tentativeId);
      const choice = input.choice;
      const validChoice = isRecord(choice) && (
        (hasExactKeys(choice, ['kind', 'mode']) && choice.kind === 'baseline' &&
          ['first-baseline', 'sync-current', 'reanalyze-range', 'reanalyze-book'].includes(choice.mode as string)) ||
        (hasExactKeys(choice, ['kind', 'categoryId']) && choice.kind === 'review' && isReviewCategoryId(choice.categoryId)) ||
        (hasExactKeys(choice, ['kind', 'typeId']) && choice.kind === 'writing' && isBoundedString(choice.typeId, 64)));
      const writing = input.writing;
      const validWriting = writing === undefined ||
        (isRecord(writing) && hasExactKeys(writing, ['audience', 'channel']) && isBoundedString(writing.audience, 240, true) && isBoundedString(writing.channel, 240, true));
      if (!validUuid(input.bookId) || !validUuid(input.draftId) || !validUuid(input.versionId) || !validChoice || !validWriting) throw new ProtocolError(tentativeId);
      break;
    }
    case 'promoteAnswerToTaskIntentDraft': {
      const input = requireInput(value.input, ['bookId', 'dialogueId', 'attemptId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.dialogueId) || !validUuid(input.attemptId)) throw new ProtocolError(tentativeId);
      break;
    }
    // Agent 工作区 (Issue #90, wave 13 slice 13a): the route's Book; a round's exact span as a dialogue names one and the
    // instruction bounded as a dialogue question is; a held round by its identity.
    case 'inspectAgentWorkspace': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (!validUuid(input.bookId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'proposeAgentWorkspaceChangeSet': {
      const input = requireInput(value.input, ['bookId', 'selection', 'instruction'], tentativeId);
      if (!validUuid(input.bookId) || input.selection === null || !validSelection(input.selection) ||
          !isBoundedString(input.instruction, 4 * MAX_DIALOGUE_QUESTION_CHARACTERS)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'promoteAgentWorkspaceProposals':
    case 'discardAgentWorkspaceProposals': {
      const input = requireInput(value.input, ['bookId', 'proposalSetId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.proposalSetId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 润色这段 and 基于当前稿件重新生成建议 (Issue #842): the route's Book and the exact span as a mark names one; a conflict unit by
    // its index on the basis the read answered; either request read again by its identity within the route's Book.
    case 'inspectFastInteractionRoutes': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (!validUuid(input.bookId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'polishSelection': {
      const input = requireInput(value.input, ['bookId', 'selection'], tentativeId);
      if (!validUuid(input.bookId) || input.selection === null || !validSelection(input.selection)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'inspectFastInteractionRequest':
    case 'inspectScopedAiEdit': {
      const input = requireInput(value.input, ['bookId', 'requestId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.requestId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 🔒 锁定 and 就选中部分让 AI 修改 (Issue #1412): a manuscript branch, its lock targets and the exact frozen scope.
    case 'inspectAiEditLocks': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId'], tentativeId);
      if (!validUuid(input.manuscriptId) || !validUuid(input.branchId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'setAiEditLocks': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'targets', 'locked', 'expectedLocksDigest'], tentativeId);
      if (!validUuid(input.manuscriptId) || !validUuid(input.branchId) || typeof input.locked !== 'boolean' ||
          !isBoundedString(input.expectedLocksDigest, 64) || !HEX_DIGEST_PATTERN.test(input.expectedLocksDigest) ||
          !Array.isArray(input.targets) || input.targets.length < 1 || input.targets.length > MAX_AI_EDIT_LOCK_TARGETS ||
          !input.targets.every((target) => isRecord(target) && (
            (hasExactKeys(target, ['kind', 'blockId']) && target.kind === 'block' && isBoundedString(target.blockId, 28) && MARK_BLOCK_PATTERN.test(target.blockId)) ||
            (hasExactKeys(target, ['kind', 'headingBlockId']) && target.kind === 'section' && isBoundedString(target.headingBlockId, 28) && MARK_BLOCK_PATTERN.test(target.headingBlockId))))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'startScopedAiEdit': {
      const input = requireInputWithOptional(value.input, ['bookId', 'manuscriptId', 'branchId', 'baseRevisionId', 'expectedJournalSequence', 'expectedLocksDigest', 'instruction', 'scope'], ['clientCommandId', 'executionConfig', 'rememberedChoice', 'shownDefault'], tentativeId);
      if (input.shownDefault !== undefined && !validRuntimeExecutionConfig(input.shownDefault)) throw new ProtocolError(tentativeId);
      if (input.rememberedChoice !== undefined && typeof input.rememberedChoice !== 'boolean') throw new ProtocolError(tentativeId);
      if (input.clientCommandId !== undefined && !validUuid(input.clientCommandId)) throw new ProtocolError(tentativeId);
      if (input.executionConfig !== undefined && !validRuntimeExecutionConfig(input.executionConfig)) throw new ProtocolError(tentativeId);
      const scope = input.scope;
      const validScope = isRecord(scope) && (
        (hasExactKeys(scope, ['mode', 'span']) && scope.mode === 'selected-only' && Array.isArray(scope.span) && scope.span.length >= 1 &&
          scope.span.length <= MAX_SELECTION_SPAN_BLOCKS && scope.span.every((pin) => isRecord(pin) && hasExactKeys(pin, ['blockId', 'blockDigest', 'fromGrapheme', 'toGrapheme']) &&
            isBoundedString(pin.blockId, 28) && MARK_BLOCK_PATTERN.test(pin.blockId) && isBoundedString(pin.blockDigest, 64) && HEX_DIGEST_PATTERN.test(pin.blockDigest) &&
            isSafeInteger(pin.fromGrapheme, 0) && isSafeInteger(pin.toGrapheme, 0))) ||
        (hasExactKeys(scope, ['mode', 'range']) && scope.mode === 'unlocked-only' && isRecord(scope.range) && (
          (hasExactKeys(scope.range, ['kind']) && scope.range.kind === 'document') ||
          (hasExactKeys(scope.range, ['kind', 'headingBlockId']) && scope.range.kind === 'section' && isBoundedString(scope.range.headingBlockId, 28) && MARK_BLOCK_PATTERN.test(scope.range.headingBlockId)))));
      if (!validUuid(input.bookId) || !validUuid(input.manuscriptId) || !validUuid(input.branchId) || !validUuid(input.baseRevisionId) ||
          !isSafeInteger(input.expectedJournalSequence, 0) || !isBoundedString(input.expectedLocksDigest, 64) || !HEX_DIGEST_PATTERN.test(input.expectedLocksDigest) ||
          !isBoundedString(input.instruction, MAX_SCOPED_AI_EDIT_INSTRUCTION_CHARACTERS * 2) || !validScope) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'regenerateProposalConflictUnit': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId', 'markId', 'basisDigest', 'unitIndex'], tentativeId);
      if (
        !validUuid(input.manuscriptId) || !validUuid(input.branchId) || !validUuid(input.markId) ||
        !isBoundedString(input.basisDigest, 64) || !HEX_DIGEST_PATTERN.test(input.basisDigest) ||
        !isSafeInteger(input.unitIndex, 0) || input.unitIndex >= MAX_PROPOSAL_CONFLICT_UNITS
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectBookTasks':
    case 'inspectProductionDocuments': {
      const input = requireInput(value.input, ['bookId'], tentativeId);
      if (!validUuid(input.bookId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 图书交付包 (Issue #416, S67a): the route's Book, and for 准备 the purpose within its bound and the content's digest.
    // Since Issue #1405 both may name the derivative documents ticked for it, each at one saved version.
    case 'inspectBookDeliveryPackage': {
      const input = requireInputWithOptional(value.input, ['bookId'], ['documents'], tentativeId);
      if (!validUuid(input.bookId) || !validPackageDocumentChoices(input.documents)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareBookDeliveryPackage': {
      const input = requireInputWithOptional(value.input, ['bookId', 'purpose', 'expectedContentDigest'], ['documents'], tentativeId);
      if (!validUuid(input.bookId) || !validPublicationText(input.purpose, MAX_BOOK_DELIVERY_PACKAGE_PURPOSE_CHARACTERS) ||
          !isBoundedString(input.expectedContentDigest, 64) || !HEX_DIGEST_PATTERN.test(input.expectedContentDigest) ||
          !validPackageDocumentChoices(input.documents)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // Its export (Issue #416, S67b): one version of the route's Book's package, the folder the dialog returned, an export.
    case 'reviewBookDeliveryPackageExport': {
      const input = requireInputWithOptional(value.input, ['bookId', 'packageVersionId', 'options'], ['offset', 'route'], tentativeId);
      if (input.route !== undefined && input.route !== 'archive') throw new ProtocolError(tentativeId);
      if (input.offset !== undefined && (!isSafeInteger(input.offset) || input.offset > Number.MAX_SAFE_INTEGER - MAX_BOOK_DELIVERY_PACKAGE_EXPORT_FILES_LISTED)) throw new ProtocolError(tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.packageVersionId) || !validPackageExportOptions(input.options)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareBookDeliveryPackageExport': {
      const input = requireInputWithOptional(value.input, ['bookId', 'packageVersionId', 'options', 'reviewDigest', 'folder', 'memberKeys'], ['offset'], tentativeId);
      if (input.offset !== undefined && (!isSafeInteger(input.offset) || input.offset > Number.MAX_SAFE_INTEGER - MAX_BOOK_DELIVERY_PACKAGE_EXPORT_FILES_LISTED)) throw new ProtocolError(tentativeId);
      if (!Array.isArray(input.memberKeys) || input.memberKeys.length === 0 || input.memberKeys.length > MAX_BOOK_DELIVERY_PACKAGE_EXPORT_FILES_LISTED ||
          !input.memberKeys.every((key) => isBoundedString(key, 80)) || new Set(input.memberKeys).size !== input.memberKeys.length) throw new ProtocolError(tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.packageVersionId) || !validPackageExportOptions(input.options) ||
          !isBoundedString(input.reviewDigest, 64) ||
          !HEX_DIGEST_PATTERN.test(input.reviewDigest) || !isBoundedString(input.folder, MAX_EXPORT_DESTINATION_CODE_UNITS) ||
          !isAbsolute(input.folder)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'prepareBookDeliveryPackageArchiveExport': {
      // The archive binds every content member (Issue #959): it names none.
      const input = requireInputWithOptional(value.input, ['bookId', 'packageVersionId', 'options', 'reviewDigest', 'destination'], ['offset'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.packageVersionId) || !validPackageExportOptions(input.options) ||
        !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
        !isBoundedString(input.destination, MAX_EXPORT_DESTINATION_CODE_UNITS) || !isAbsolute(input.destination) ||
        (input.offset !== undefined && (!isSafeInteger(input.offset) || input.offset > Number.MAX_SAFE_INTEGER - MAX_BOOK_DELIVERY_PACKAGE_EXPORT_FILES_LISTED))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'cancelBookDeliveryPackageArchiveExport':
    case 'cancelBookDeliveryPackageExport': {
      const input = requireInput(value.input, ['jobId'], tentativeId);
      if (!validUuid(input.jobId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'approveBookDeliveryPackageArchiveExport':
    case 'approveBookDeliveryPackageExport': {
      const input = requireInput(value.input, ['bookId', 'exportId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.exportId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 维护事项 (Issue #426, S68a): the route's Book, one of its designations or cases, and words within their bounds.
    case 'inspectMaintenanceCase': {
      const input = requireInputWithOptional(value.input, ['bookId', 'caseId'], ['beforeRevision', 'afterPublicationOrdinal', 'errataVersionId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.caseId) ||
          (input.beforeRevision !== undefined && !isSafeInteger(input.beforeRevision, 1)) ||
          (input.afterPublicationOrdinal !== undefined && !isSafeInteger(input.afterPublicationOrdinal, 0)) ||
          (input.errataVersionId !== undefined && !validUuid(input.errataVersionId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'listMaintenanceCases': {
      const input = requireInput(value.input, ['bookId', 'publicationVersionId', 'beforeOrdinal'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.publicationVersionId) || typeof input.beforeOrdinal !== 'number' ||
          !Number.isSafeInteger(input.beforeOrdinal) || input.beforeOrdinal < 1) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'recordMaintenanceCase': {
      const input = requireInput(value.input, ['bookId', 'publicationVersionId', 'classification', 'reason', 'evidence'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.publicationVersionId) || typeof input.classification !== 'string' ||
          !(MAINTENANCE_CLASSIFICATIONS as readonly string[]).includes(input.classification) ||
          !validPublicationText(input.reason, MAX_MAINTENANCE_REASON_CHARACTERS) ||
          (input.evidence !== null && !validPublicationText(input.evidence, MAX_MAINTENANCE_EVIDENCE_CHARACTERS))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'appendMaintenanceCaseRevision': {
      const input = requireInput(value.input, ['bookId', 'caseId', 'expectedRevision', 'step'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.caseId) || !isSafeInteger(input.expectedRevision, 1) || !validMaintenanceStep(input.step)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'saveMaintenanceErrata': {
      const input = requireInput(value.input, ['bookId', 'caseId', 'expectedRevision', 'body'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.caseId) || !isSafeInteger(input.expectedRevision, 1) ||
          !validPublicationText(input.body, MAX_MAINTENANCE_ERRATA_CHARACTERS)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'saveProductionDocumentType': {
      const input = requireInputWithOptional(value.input, ['name'], ['typeId', 'description'], tentativeId);
      if (!validPublicationText(input.name, 80) || (input.typeId !== undefined && !validProductionDocumentTypeId(input.typeId)) ||
          (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 2000))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'deleteProductionDocumentType': {
      const input = requireInputWithOptional(value.input, ['typeId'], ['fallbackTypeId'], tentativeId);
      if (!validProductionDocumentTypeId(input.typeId) || (input.fallbackTypeId !== undefined && !validProductionDocumentTypeId(input.fallbackTypeId))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'reorderProductionDocumentTypes': {
      const input = requireInput(value.input, ['typeIds'], tentativeId);
      if (!Array.isArray(input.typeIds) || input.typeIds.length > 1000 || !input.typeIds.every(validProductionDocumentTypeId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'updateProductionDocumentMeta': {
      const input = requireInputWithOptional(value.input, ['bookId', 'documentId'], ['typeId', 'finalized', 'deleted'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.documentId) || (input.typeId !== undefined && !validProductionDocumentTypeId(input.typeId)) ||
          (input.finalized !== undefined && typeof input.finalized !== 'boolean') || (input.deleted !== undefined && typeof input.deleted !== 'boolean')) throw new ProtocolError(tentativeId);
      break;
    }
    case 'renameProductionDocument': {
      const input = requireInput(value.input, ['bookId', 'documentId', 'title'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.documentId) || publicationText(input.title, 80) === null) throw new ProtocolError(tentativeId);
      break;
    }
    case 'createProductionDocument': {
      const input = requireInputWithOptional(value.input, ['bookId', 'typeId'], ['sourceVersionId', 'title'], tentativeId);
      if (!validUuid(input.bookId) || !validProductionDocumentTypeId(input.typeId) || (input.sourceVersionId != null && !validUuid(input.sourceVersionId)) || (input.title !== undefined && publicationText(input.title, 80) === null)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'decideProductionDocumentType': {
      const input = requireInput(value.input, ['bookId', 'typeId', 'notForThisBook'], tentativeId);
      if (!validUuid(input.bookId) || !validProductionDocumentTypeId(input.typeId) || typeof input.notForThisBook !== 'boolean') {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'saveProductionDocumentVersion': {
      const input = requireInput(value.input, ['bookId', 'documentId', 'branchId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.documentId) || !validUuid(input.branchId)) throw new ProtocolError(tentativeId);
      break;
    }
    // 交付 (Issue #415, S66b): a document's saved version, a recipient from the house's list or in the editor's own
    // words, and an optional note, bounded here exactly as the store bounds them.
    case 'recordProductionDocumentDelivery': {
      const input = requireInput(value.input, ['bookId', 'documentId', 'version', 'recipient', 'note'], tentativeId);
      const recipient = input.recipient;
      const version = input.version;
      if (!validUuid(input.bookId) || !validUuid(input.documentId) || !isRecord(version) ||
          !(version.kind === 'saved' ? hasExactKeys(version, ['kind', 'revisionId']) && validUuid(version.revisionId)
            : version.kind === 'current' && hasExactKeys(version, ['kind', 'workingDigest']) &&
              isBoundedString(version.workingDigest, 64) && HEX_DIGEST_PATTERN.test(version.workingDigest)) ||
          !isRecord(recipient) || !hasExactKeys(recipient, ['kind', 'custom']) ||
          !PRODUCTION_DOCUMENT_RECIPIENT_KINDS.includes(recipient.kind as ProductionDocumentRecipientKind) ||
          (recipient.kind === 'custom'
            ? !validPublicationText(recipient.custom, MAX_PRODUCTION_DOCUMENT_RECIPIENT_CHARACTERS)
            : recipient.custom !== null) ||
          (input.note !== null && !validPublicationText(input.note, MAX_PRODUCTION_DOCUMENT_DELIVERY_NOTE_CHARACTERS))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // A document's workflow phase (Issue #415, S66c): a known phase and move, the count the editor saw, and a reason — a
    // choice and optional words within their bound — or none. Which moves need a reason is the store's to decide.
    case 'transitionProductionDocumentPhase': {
      const input = requireInput(value.input, ['bookId', 'documentId', 'phaseId', 'action', 'expectedTransitions', 'reason'], tentativeId);
      const reason = input.reason;
      if (!validUuid(input.bookId) || !validUuid(input.documentId) ||
          !PRODUCTION_DOCUMENT_PHASE_IDS.includes(input.phaseId as ProductionDocumentPhaseId) ||
          !PRODUCTION_DOCUMENT_PHASE_ACTIONS.includes(input.action as ProductionDocumentPhaseAction) ||
          !isSafeInteger(input.expectedTransitions) || (input.expectedTransitions as number) < 0 || (input.expectedTransitions as number) > 1_000_000 ||
          (reason !== null && (!isRecord(reason) || !hasExactKeys(reason, ['choice', 'text']) || !isBoundedString(reason.choice, 32) ||
            !/^[a-z]+(?:-[a-z]+)*$/.test(reason.choice as string) ||
            (reason.text !== null && !validPublicationText(reason.text, MAX_PRODUCTION_DOCUMENT_PHASE_REASON_CHARACTERS))))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    // ④ 导出 (Issue #413). The version is the current revision or one milestone of the route's Book, the options
    // are exactly the three switches, and the destination — only ever the main process's, from the system
    // dialog — is an absolute path within the bound; whether it may be written is the store's to decide.
    // The format (Issue #500, S64b) is optional: a request without it still means DOCX.
    case 'reviewManuscriptExport': {
      const input = requireInputWithOptional(value.input, ['bookId', 'target', 'options'], ['format'], tentativeId);
      const compile = isRecord(input.target) && input.target.kind === 'book-review-report' &&
        (hasExactKeys(input.target, ['kind']) || hasExactKeys(input.target, ['kind', 'reviewRunId']) && validUuid(input.target.reviewRunId));
      if (!validUuid(input.bookId) || !(compile || validExportTarget(input.target)) || !validExportOptions(input.options) ||
          (Object.hasOwn(input, 'format') && !validExportFormat(input.format))) throw new ProtocolError(tentativeId);
      break;
    }
    case 'prepareManuscriptExport': {
      const input = requireInputWithOptional(value.input, ['bookId', 'revisionId', 'target', 'options', 'reviewDigest', 'destination'], ['format'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.revisionId) || !validExportTarget(input.target) ||
          !validExportOptions(input.options) || !isBoundedString(input.reviewDigest, 64) || !HEX_DIGEST_PATTERN.test(input.reviewDigest) ||
          !isBoundedString(input.destination, MAX_EXPORT_DESTINATION_CODE_UNITS) || !isAbsolute(input.destination) ||
          (Object.hasOwn(input, 'format') && !validExportFormat(input.format))) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'approveManuscriptExport':
    case 'stageManuscriptExport':
    case 'inspectManuscriptExportReceipt': {
      const input = requireInput(value.input, ['bookId', 'preparationId'], tentativeId);
      if (!validUuid(input.bookId) || !validUuid(input.preparationId)) throw new ProtocolError(tentativeId);
      break;
    }
    case 'undoManuscript':
    case 'redoManuscript': {
      // `expectedStepId` (Issue #1654): the review page's 撤销本批应用 names the batch step it means.
      const input = requireInputWithOptional(value.input, ['manuscriptId', 'branchId', 'expectedWorkingDigest'], value.op === 'undoManuscript' ? ['expectedStepId'] : [], tentativeId);
      if (
        !isBoundedString(input.manuscriptId, 36) ||
        !UUID_PATTERN.test(input.manuscriptId) ||
        !isBoundedString(input.branchId, 36) ||
        !UUID_PATTERN.test(input.branchId) ||
        !isBoundedString(input.expectedWorkingDigest, 64) ||
        !HEX_DIGEST_PATTERN.test(input.expectedWorkingDigest) ||
        (Object.hasOwn(input, 'expectedStepId') && !(isBoundedString(input.expectedStepId, 36) && UUID_PATTERN.test(input.expectedStepId as string)))
      ) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    case 'inspectEditorHistory': {
      const input = requireInput(value.input, ['manuscriptId', 'branchId'], tentativeId);
      if (!isBoundedString(input.manuscriptId, 36) || !UUID_PATTERN.test(input.manuscriptId) || !isBoundedString(input.branchId, 36) || !UUID_PATTERN.test(input.branchId)) {
        throw new ProtocolError(tentativeId);
      }
      break;
    }
    default:
      throw new ProtocolError(tentativeId);
  }
  return value as ServiceRequest;
}
