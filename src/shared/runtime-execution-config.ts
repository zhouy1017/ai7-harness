/** One execution choice shared by role defaults and dispatch overrides (#1453, #1455).
 * Missing fields inherit the role default; `off` explicitly omits the effort control on the wire.
 * Effort identifiers are vendor data, not a model/level admission list.
 */
import type { ServiceOperationMap, PrepareReviewRunInput, EvidenceAssuranceLevel } from './protocol.js';
import type { PlanEditsProjection } from './protocol/analysis-plan.js';
import type { BookBriefLaunchChoice, BookBriefUseProjection } from './protocol/book-brief.js';

export interface RuntimeExecutionConfig {
  readonly modelConnectionId?: string;
  readonly modelId?: string;
  readonly reasoningEffort?: string;
}

export const REVIEW_TIERS = ['low', 'medium', 'high'] as const;
export type ReviewTier = typeof REVIEW_TIERS[number];
export const REVIEW_TIER_LABELS = { low: '低', medium: '中', high: '高' } as const;
export type ReviewModelTiers = Readonly<Partial<Record<ReviewTier, Required<RuntimeExecutionConfig>>>>;
export function validReviewModelTiers(value: unknown): value is ReviewModelTiers {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([tier, config]) => REVIEW_TIERS.includes(tier as ReviewTier) && validRuntimeExecutionConfig(config) &&
      config.modelConnectionId !== undefined && config.modelId !== undefined && config.reasoningEffort !== undefined);
}

/** Only the explicitly assigned checks participate. Custom checks need a deliberate choice. */
export function reviewTier(categoryId: string): ReviewTier | null {
  switch (categoryId) {
    case 'typos-and-usage': case 'style-and-format': return 'low';
    case 'series-consistency': case 'cross-deliverable-consistency': case 'academic-integrity': case 'factual-review': return 'medium';
    case 'literary-expression': case 'publication-risk': case 'read-through': case 'plot-consistency': return 'high';
    default: return null;
  }
}

export const DISPATCH_TASK_KINDS = ['review-run', 'baseline-analysis', 'custom-analysis', 'writing', 'initial-evaluation', 'readers-report', 'evaluation-rewrite', 'scoped-ai-edit'] as const;
export type DispatchTaskKind = (typeof DISPATCH_TASK_KINDS)[number];

/** Launch operation → local preference kind, shared by ordinary and cross-Book starts. */
export const LEDGER_TASK_LAUNCH_KINDS = {
  launchBaselineAnalysis: 'baseline-analysis', launchCustomAnalysis: 'custom-analysis', launchWritingTask: 'writing',
  launchInitialEvaluation: 'initial-evaluation', launchReadersReport: 'readers-report', launchEvaluationRewrite: 'evaluation-rewrite',
} as const satisfies Readonly<Record<string, DispatchTaskKind>>;
export type LedgerTaskLaunchOperation = keyof typeof LEDGER_TASK_LAUNCH_KINDS;

export interface TaskExecutionLaunchInput {
  readonly clientCommandId: string;
  readonly executionConfig?: RuntimeExecutionConfig;
  /** A remembered catalogue choice may fall back; an explicit choice keeps upstream validation. */
  readonly rememberedChoice?: boolean;
  /** A request read from a stopped Task is checked again before a new command launches it. */
  readonly relaunchOf?: TaskRelaunchSource;
}

export interface TaskRelaunchSource {
  readonly kind: 'baseline-analysis' | 'initial-evaluation' | 'readers-report' | 'evaluation-rewrite' | 'writing' | 'review-run';
  readonly ref: string;
  readonly runRecordId: string;
  readonly revision: string;
  readonly cancelsFirst: boolean;
}

export function validTaskRelaunchSource(value: unknown): value is TaskRelaunchSource {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  const uuid = (value: unknown): boolean => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
  return Object.keys(source).length === 5 && ['baseline-analysis', 'initial-evaluation', 'readers-report', 'evaluation-rewrite', 'writing', 'review-run'].includes(String(source.kind)) &&
    uuid(source.ref) && uuid(source.runRecordId) && typeof source.revision === 'string' && (source.kind === 'review-run' ? /^\d+:\d+:\d+:[0-9a-f]{64}$/u : /^[0-9a-f]{64}$/u).test(source.revision) && typeof source.cancelsFirst === 'boolean';
}

export interface LedgerTaskExecutionLaunchInput extends TaskExecutionLaunchInput {
  readonly redoOf?: string | null;
  /** Existing optional budget/retry controls, frozen in the first plan rather than a later plan revision. */
  readonly planEdits?: PlanEditsProjection;
  readonly startWhen?: 'now' | 'idle' | 'when-online';
  /** The `startReceipt` of the plan the editor read. Named, nothing starts unless its recipients are still the ones read; a start with no plan read names none. */
  readonly previewed?: string;
}

export interface TaskExecutionLaunchResult {
  readonly taskIntentId: string;
  readonly runRecordId: string;
  readonly launchNotice?: string;
  readonly waitingForNetwork?: boolean;
}

export type ReviewExecutionLaunchInput = PrepareReviewRunInput & TaskExecutionLaunchInput & {
  /** Omitted for a single choice. Presence requires an exact match for every model-backed check. */
  readonly reviewModelTiers?: ReviewModelTiers;
  readonly evidenceAssuranceLevel?: EvidenceAssuranceLevel;
  readonly planEdits?: Omit<PlanEditsProjection, 'evidenceAssuranceLevel'>;
  readonly startWhen?: 'now' | 'idle' | 'when-online';
  /** The editor's choice of imported Skills for this review (Issue #1772). */
  readonly skills?: import('./protocol/skill-library.js').TaskSkillChoices;
  /** The 本书编辑简报 version this start was read under, and what holds for this review alone (Issue #1872). */
  readonly brief?: BookBriefLaunchChoice;
  /**
   * The `startReceipt` of the preview the editor read. Named, the start is refused unless every recipient is still that preview's;
   * 全面审阅 always names one. It is a comparison and permits nothing by itself.
   */
  readonly previewed?: string;
  /** 全面审阅 of a manuscript without chapter titles: the exact text the editor confirmed is meant so (Issue #1884). */
  readonly confirmedWithoutChapters?: string;
};
export type TaskLaunchPreviewOperation = LedgerTaskLaunchOperation | 'launchReviewRun' | 'startScopedAiEdit';
export type TaskLaunchPreviewInput = { bookId: string; launch: { [K in TaskLaunchPreviewOperation]: {
  operation: K; input: Omit<ServiceOperationMap[K]['input'], 'bookId'>;
} }[TaskLaunchPreviewOperation] };

export interface TaskLaunchPreviewProjection {
  readonly reviewAssignments?: readonly string[];
  readonly steps: ReadonlyArray<string>;
  readonly scope: string;
  readonly units: number;
  readonly reference: ReadonlyArray<string>;
  readonly send: string;
  readonly usage: string;
  readonly adaptations: ReadonlyArray<string>;
  /** 预计 (Issue #1670): the plan's estimate, with a duration only when measured. */
  readonly estimate?: import('./protocol/task-plan.js').TaskEstimateProjection;
  /** What the `skills` of the launch come to under this plan (Issue #1772); present only when it names them. */
  readonly skills?: import('./protocol/skill-library.js').TaskSkillsPreview;
  /** What each check would carry of the Book's brief, and what stays out (Issue #1872); present on a review. */
  readonly bookBrief?: BookBriefUseProjection;
  /** Names every recipient this preview froze, for the `previewed` of the start it is shown for; present on a review and on every task's plan. */
  readonly startReceipt?: string;
}

export function validReasoningEffort(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/u.test(value);
}

export function sentReasoningEffort(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === 'off' ? null : value;
}

export function resolveRuntimeExecutionConfig(defaults: RuntimeExecutionConfig, override: RuntimeExecutionConfig = {}): RuntimeExecutionConfig {
  return { ...defaults, ...Object.fromEntries(Object.entries(override).filter(([, value]) => value !== undefined)) };
}

/** Closed IPC shape; readiness and vendor acceptance remain the service/provider's decisions. */
export function validRuntimeExecutionConfig(value: unknown): value is RuntimeExecutionConfig {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const config = value as Record<string, unknown>;
  const text = (value: unknown, max: number): boolean => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed();
  return Object.keys(config).every(key => ['modelConnectionId', 'modelId', 'reasoningEffort'].includes(key)) &&
    (config.modelConnectionId === undefined || text(config.modelConnectionId, 128)) &&
    (config.modelId === undefined || text(config.modelId, 256)) &&
    (config.reasoningEffort === undefined || validReasoningEffort(config.reasoningEffort));
}
