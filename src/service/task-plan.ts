import { markModelLabels } from './editorial-mark-source.js';
import { baselineSynopsisSent, baselineSynopsisTechnical } from '../shared/baseline-synopsis-wording.js';
import { REVIEW_SYNTHESIS_PLAN_LINE } from '../shared/review-synthesis-wording.js';
import { analysisRunSummary } from '../shared/analysis-run-summary.js';
import { housePreferenceLabel } from './learning/memory-facade.js';
import { analysisBytePage, serializedBytes } from './analysis/baseline-analysis-wire.js';
import { canonicalJson, requireAnalysis, sha256Hex } from './analysis/canonical.js';
import { MAX_FRAME_BYTES } from '../shared/protocol.js';
import type { BookTasksProjection, FrozenSeriesScope, ReviewWorkspaceProjection, TaskIntentDraftsProjection } from '../shared/protocol.js';

import { researchDecisionLine, researchModelChannelLabel } from '../shared/research-status.js';
import { SEARCH_BACKENDS } from './provider/search-backends.js';
import { materialSettledReason, taskMaterialReferenceLine, type TaskMaterialReading } from './task-material-references.js';

import type {
  AnalysisReusePlanCounts,
  BaselineAnalysisPlanRevisionProjection,
  DefaultExecutionRuleBinding,
  BaselineAnalysisProjection,
  InitialEvaluationProjection,
  InitialEvaluationTaskMode,
  ReadersReportProjection,
  ReadersReportTemplate,
  EvaluationRewriteProjection,
  WritingProjection,
  BaselineAnalysisSelectedRange,
  PlanRevisionDiffEntryProjection,
  PlanRevisionDiffValue,
  ProviderProcessingPin,
  RunBudgetCeilingState,
  TaskAuthorizationProjection,
  TaskPlanDefaultRuleProjection,
  TaskPlanDriftEntryProjection,
  TaskPlanProjection,
  TaskEstimateProjection,
  TaskPlanClarificationProjection,
  TaskPlanRedoProjection,
  TaskPlanReprepareProjection,
  TaskPlanRunControlProjection,
  TaskPlanStartProjection,
  TaskPlanStepProjection,
} from '../shared/protocol.js';
import { MODEL_SERVICE_ROUTES, BASELINE_ANALYSIS_MODE_GOALS, BASELINE_ANALYSIS_TASK_GOAL, READERS_REPORT_TEMPLATE_LABELS, LEARNING_INFLUENCE_WITHDRAWN_LABEL, SERIES_RETRIEVAL_SCOPE_CHANGED_LABEL } from '../shared/protocol.js';
import { EVIDENCE_ASSURANCE_LEVELS, EVIDENCE_ASSURANCE_LEVEL_CONSEQUENCES, EVIDENCE_ASSURANCE_LEVEL_LABELS, type EvidenceAssuranceLevel } from '../shared/protocol.js';
import { CONFIGURED_PROVIDER_LABELS } from '../shared/provider-configuration.generated.js';
import type { ClarificationFacts } from './analysis/clarifications.js';
import { namedNonEffects, RUN_QUEUED_LABEL, RUN_WAITING_IDLE_LABEL } from './analysis/baseline-analysis-store.js';
import type { ManifestBlockInput } from './analysis/coverage-manifest.js';
import { planEditsOf, PLAN_CEILING_LAUNCH_REASON, PLAN_EDITABLE_ADAPTATIONS, PLAN_EDIT_ADAPTATION_LABELS, PLAN_EDIT_STEP_LABELS } from './analysis/plan-edits.js';
import type { Connectivity } from './connectivity.js';
import { PLAN_MOVED_LABEL } from './reconnect-preflight.js';
import { graphemeCount, sliceGraphemes } from './analysis/factual-review-contract.js';
import type { ReviewRunPlanFacts } from './review/review-runs.js';
import { ledgerPlanEstimate, taskEstimate } from './task-estimate.js';
import { WRITING_COPY_SIZES, WRITING_COPY_SIZES_V1, WRITING_EXEMPLAR_MOVED, type WritingCopyRules, writingExemplarLine, type WritingContractInput } from './writing/writing-contract.js';
import type { WritingMaterialSource } from './writing-tasks.js';

const TASK_PLAN_LIST_PATHS = ['drift.entries', 'edit.lastEdit.entries', 'resend.units', 'unconfirmed.ranges',
  'runControl.outcomeUnknown.units', 'runControl.continuation.pendingAnswerUnits', 'runControl.cancel.impact', 'clarifications'] as const;
// As #988's, oversized replies share this budget. Cancellation details also keep their fifty-item default.
const TASK_REPLY_BUDGET = MAX_FRAME_BYTES - 72 * 1024;
const INLINE_SHARE = 32 * 1024;
const PAGE_BYTES = 64 * 1024;
const CANCELLATION_PATH = 'runControl.cancel.impact';
const CANCELLATION_DETAIL_ITEMS = 50;

function taskPlanValue(plan: unknown, path: string): unknown {
  let value = plan;
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function replaceTaskPlanValue(plan: unknown, path: string, value: unknown): void {
  const keys = path.split('.');
  let parent = plan as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
  parent[keys.at(-1)!] = value;
}

function taskPlanPaths(plan: TaskPlanProjection): string[] {
  return [...TASK_PLAN_LIST_PATHS, ...plan.technical.map((_, index) => `technical.${index}.value`), 'resend.statement'];
}

/**
 * A page, inline or read, is never empty while its value holds more: a read always advances, and a consumer that asks whether
 * a list is empty, or reads its first entries — open questions come first — is never misled by the cut.
 */
function planValuePage(value: ReadonlyArray<unknown> | string, afterOrdinal: number, budget: number, limit = Infinity) {
  if (typeof value === 'string') {
    const points = [...value];
    const selected: string[] = [];
    let bytes = 2;
    for (const point of points.slice(afterOrdinal)) {
      const size = serializedBytes(point) - 2;
      if (selected.length > 0 && bytes + size > budget) break;
      selected.push(point); bytes += size;
    }
    const end = afterOrdinal + selected.length;
    return { items: selected.join(''), shown: selected.length, total: points.length, nextOrdinal: end < points.length ? end : null };
  }
  const indexed = value.map((item, index) => ({ item, ordinal: index + 1 }));
  const page = analysisBytePage(indexed.slice(afterOrdinal, afterOrdinal + limit), afterOrdinal, (row) => row.ordinal, budget);
  const end = afterOrdinal + page.items.length;
  return { items: page.items.map((row) => row.item),
    shown: page.items.length, total: indexed.length, nextOrdinal: end < indexed.length ? end : null };
}

/** Snapshot-pinned, read-only paging of the drawer's own complete derivation. */
export function taskPlanPage(plan: TaskPlanProjection, path: string, afterOrdinal: number, digest: string) {
  requireAnalysis(taskPlanPaths(plan).includes(path), 'TASK_PLAN_PAGE_INVALID', '任务计划读取范围无效。');
  const value = taskPlanValue(plan, path);
  requireAnalysis(typeof value === 'string' || Array.isArray(value), 'TASK_PLAN_PAGE_INVALID', '任务计划读取范围无效。');
  requireAnalysis(sha256Hex(canonicalJson(value)) === digest, 'TASK_PLAN_PAGE_CHANGED', '任务计划已变化，请重新打开计划。');
  const page = planValuePage(value, afterOrdinal, PAGE_BYTES,
    path === CANCELLATION_PATH ? CANCELLATION_DETAIL_ITEMS + (afterOrdinal === 0 ? 1 : 0) : Infinity);
  requireAnalysis(afterOrdinal <= page.total, 'TASK_PLAN_PAGE_INVALID', '任务计划读取位置无效。');
  return { path, items: page.items, nextOrdinal: page.nextOrdinal, digest };
}

export const REVIEW_CHAPTER_PAGE_PATH = 'scopeOptions.chapters.chapters';
/**
 * What of a review workspace grows with the Book's chapters or the Run's findings (#1592), paged at the transport edge and
 * read back through `getTaskPlanPage` with the opened Run's identity. The findings themselves page by their own cursor.
 */
export const REVIEW_WORKSPACE_PAGE_PATHS: readonly string[] = [REVIEW_CHAPTER_PAGE_PATH, 'run.report.record.findings.entries',
  'run.report.record.mustItems.items', 'run.report.record.appendix.referencedRules', 'run.report.record.statistics.rows', 'run.localCheck.excluded',
  'historical.report.record.findings.entries', 'historical.report.record.mustItems.items', 'historical.report.record.appendix.referencedRules',
  'historical.report.record.statistics.rows'];
export function reviewWorkspacePage(workspace: ReviewWorkspaceProjection, path: string, afterOrdinal: number, digest: string) {
  requireAnalysis(REVIEW_WORKSPACE_PAGE_PATHS.includes(path), 'TASK_PLAN_PAGE_INVALID', '审阅读取范围无效。');
  const chapters = path === REVIEW_CHAPTER_PAGE_PATH;
  const value = taskPlanValue(workspace, path);
  requireAnalysis(Array.isArray(value) && sha256Hex(canonicalJson(value)) === digest, 'TASK_PLAN_PAGE_CHANGED',
    chapters ? '章节已变化，请重新打开审阅。' : '审阅结果已变化，请重新打开审阅。');
  const page = planValuePage(value as ReadonlyArray<unknown>, afterOrdinal, PAGE_BYTES);
  requireAnalysis(afterOrdinal <= page.total, 'TASK_PLAN_PAGE_INVALID', chapters ? '章节读取位置无效。' : '审阅读取位置无效。');
  return { path, items: page.items, nextOrdinal: page.nextOrdinal, digest };
}

/**
 * A review workspace always crosses (#1592). The chapter list is paged first, exactly as before, so every workspace that fitted
 * that way reads unchanged; only then are the report's growing lists paged too and the findings page shortened to what the
 * reply leaves — at least one finding, `findingsTruncated` set, the next page read with `findingsAfterOrdinal` as always.
 */
export function reviewWorkspaceWire(workspace: ReviewWorkspaceProjection, replyBudget = TASK_REPLY_BUDGET): ReviewWorkspaceProjection {
  if (serializedBytes(workspace) <= replyBudget) return workspace;
  const wire = reviewWorkspaceFit(workspace, [REVIEW_CHAPTER_PAGE_PATH], replyBudget, false)
    ?? reviewWorkspaceFit(workspace, REVIEW_WORKSPACE_PAGE_PATHS, replyBudget, true);
  requireAnalysis(wire !== null, 'TASK_PLAN_SUMMARY_TOO_LARGE', '审阅摘要超出可读取范围。');
  return wire!;
}

function reviewWorkspaceFit(workspace: ReviewWorkspaceProjection, paths: readonly string[], replyBudget: number, shortenFindings: boolean) {
  for (let share = INLINE_SHARE; ; share = share < 256 ? 0 : Math.floor(share / 2)) {
    const wire = structuredClone(workspace);
    const listPages: Record<string, NonNullable<ReviewWorkspaceProjection['listPages']>[string]> = {};
    for (const path of paths) {
      const value = taskPlanValue(workspace, path);
      if (!Array.isArray(value) || (path !== REVIEW_CHAPTER_PAGE_PATH && serializedBytes(value) <= share)) continue;
      const page = planValuePage(value, 0, share);
      replaceTaskPlanValue(wire, path, page.items);
      listPages[path] = { shown: page.shown, total: page.total, nextOrdinal: page.nextOrdinal, digest: sha256Hex(canonicalJson(value)) };
    }
    wire.listPages = listPages;
    if (shortenFindings && wire.run !== null && wire.run.findings.length > 1) {
      const { findings } = wire.run;
      let spent = serializedBytes({ ...wire, run: { ...wire.run, findings: [], findingsTruncated: false } });
      let kept = 0;
      for (const finding of findings) {
        const weight = serializedBytes(finding) + (kept > 0 ? 1 : 0);
        if (kept > 0 && spent + weight > replyBudget) break;
        spent += weight; kept += 1;
      }
      if (kept < findings.length) wire.run = { ...wire.run, findings: findings.slice(0, kept), findingsTruncated: true };
    }
    if (serializedBytes(wire) <= replyBudget) return wire;
    if (share === 0) return null;
  }
}

export function taskDraftsPage(projection: TaskIntentDraftsProjection, afterOrdinal: number, digest: string) {
  const value = projection.drafts;
  requireAnalysis(sha256Hex(canonicalJson(value)) === digest, 'TASK_PLAN_PAGE_CHANGED', '任务草稿已变化，请重新读取。');
  const page = planValuePage(value, afterOrdinal, PAGE_BYTES);
  requireAnalysis(afterOrdinal <= page.total, 'TASK_PLAN_PAGE_INVALID', '任务草稿读取位置无效。');
  return { path: 'drafts', items: page.items, nextOrdinal: page.nextOrdinal, digest };
}

function taskDraftsWire(projection: TaskIntentDraftsProjection): TaskIntentDraftsProjection {
  if (serializedBytes(projection) <= TASK_REPLY_BUDGET) return projection;
  const page = planValuePage(projection.drafts, 0, PAGE_BYTES);
  return { ...projection, drafts: page.items as TaskIntentDraftsProjection['drafts'],
    listPages: { drafts: { shown: page.shown, total: page.total, nextOrdinal: page.nextOrdinal, digest: sha256Hex(canonicalJson(projection.drafts)) } } };
}

export function bookTasksPage(projection: BookTasksProjection, path: string, afterOrdinal: number, digest: string) {
  requireAnalysis(projection.groups.some((_, index) => path === `groups.${index}.items`), 'TASK_PLAN_PAGE_INVALID', '任务列表读取范围无效。');
  const value = taskPlanValue(projection, path) as BookTasksProjection['groups'][number]['items'];
  requireAnalysis(sha256Hex(canonicalJson(value)) === digest, 'TASK_PLAN_PAGE_CHANGED', '任务列表已变化，请重新读取。');
  const page = planValuePage(value, afterOrdinal, PAGE_BYTES);
  requireAnalysis(afterOrdinal <= page.total, 'TASK_PLAN_PAGE_INVALID', '任务列表读取位置无效。');
  return { path, items: page.items, nextOrdinal: page.nextOrdinal, digest };
}

function bookTasksWire(projection: BookTasksProjection): BookTasksProjection {
  if (serializedBytes(projection) <= TASK_REPLY_BUDGET) return projection;
  let share = INLINE_SHARE;
  for (;;) {
    const listPages: Record<string, NonNullable<BookTasksProjection['listPages']>[string]> = {};
    const groups = projection.groups.map((group, index) => {
      if (serializedBytes(group.items) <= share) return group;
      const page = planValuePage(group.items, 0, share);
      listPages[`groups.${index}.items`] = { shown: page.shown, total: page.total, nextOrdinal: page.nextOrdinal,
        digest: sha256Hex(canonicalJson(group.items)) };
      return { ...group, items: page.items as typeof group.items };
    });
    const wire = { ...projection, groups, listPages };
    if (serializedBytes(wire) <= TASK_REPLY_BUDGET) return wire;
    requireAnalysis(share > 0, 'TASK_PLAN_SUMMARY_TOO_LARGE', '任务列表摘要超出可读取范围。');
    share = share < 256 ? 0 : Math.floor(share / 2);
  }
}

/** Bound the reply at the transport edge, preserving short replies and cancellation's fifty-detail default. */
export function taskPlanWire(plan: TaskPlanProjection, replyBudget = TASK_REPLY_BUDGET): TaskPlanProjection {
  const fits = serializedBytes(plan) <= replyBudget;
  if (fits && (plan.runControl?.cancel.impact.length ?? 0) <= CANCELLATION_DETAIL_ITEMS + 1) return plan;
  let share = INLINE_SHARE;
  for (;;) {
    const wire = structuredClone(plan);
    const pages: Record<string, NonNullable<TaskPlanProjection['listPages']>[string]> = {};
    for (const path of taskPlanPaths(plan)) {
      // Applying cancellation's item default alone does not page unrelated values in a reply that already fits.
      if (fits && share === INLINE_SHARE && path !== CANCELLATION_PATH) continue;
      const value = taskPlanValue(plan, path);
      const limit = path === CANCELLATION_PATH ? CANCELLATION_DETAIL_ITEMS + 1 : Infinity;
      if (!(typeof value === 'string' || Array.isArray(value)) || (serializedBytes(value) <= share && value.length <= limit)) continue;
      const page = planValuePage(value, 0, share, limit);
      replaceTaskPlanValue(wire, path, page.items);
      pages[path] = { shown: page.shown, total: page.total, nextOrdinal: page.nextOrdinal, digest: sha256Hex(canonicalJson(value)) };
    }
    if (Object.keys(pages).length > 0) wire.listPages = pages;
    if (serializedBytes(wire) <= replyBudget) return wire;
    requireAnalysis(share > 0, 'TASK_PLAN_SUMMARY_TOO_LARGE', '任务计划摘要超出可读取范围。');
    share = share < 256 ? 0 : Math.floor(share / 2);
  }
}

export function taskPlanOutbound(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if ('technical' in value && 'start' in value && 'edit' in value && 'ref' in value) return taskPlanWire(value as TaskPlanProjection);
  if ('scopeOptions' in value && 'categories' in value && 'bookId' in value) return reviewWorkspaceWire(value as ReviewWorkspaceProjection);
  if ('drafts' in value && 'bookTitle' in value && 'bookId' in value) return taskDraftsWire(value as TaskIntentDraftsProjection);
  if ('groups' in value && 'running' in value && 'bookId' in value) return bookTasksWire(value as BookTasksProjection);
  const record = value as Record<string, unknown>;
  let mapped = record;
  for (const key of ['result', 'projection'] as const) if (key in record) mapped = { ...mapped, [key]: taskPlanOutbound(record[key]) };
  return mapped;
}

export function seriesScopePlan(plan: TaskPlanProjection, scopes?: ReadonlyArray<FrozenSeriesScope>): TaskPlanProjection {
  if (scopes === undefined || scopes.length === 0) return plan;
  return { ...plan, seriesScopes: scopes, wording: { ...plan.wording,
    reference: [...(plan.wording?.reference ?? plan.scope.reference.map((line) => [line])), ...scopes.map((scope) => [`允许参考 · 书系《${scope.title}》的知识条目`])],
  }, scope: { ...plan.scope,
    reference: [...plan.scope.reference, ...scopes.map((scope) => `允许参考 · 书系《${scope.title}》的知识条目`)],
    notRead: plan.scope.notRead.replace('不读这本书以外的内容', '不读允许参考范围以外的内容'),
  }, technical: [...plan.technical, ...scopes.map((scope) => ({ key: `series-scope:${scope.seriesId}`, label: '书系参考范围',
    value: `《${scope.title}》 · ${scope.seriesId} · ${scope.members.length} 本成员图书的主稿件版本：${scope.members.map((member) => `${member.bookId} / ${member.revisionId ?? '暂无主稿件'}`).join('；')} · ${scope.knowledge.length} 个知识版本：${scope.knowledge.map((item) => `${item.itemId} / ${item.revisionId} / ${item.digest}`).join('；')} · ${scope.exclusions.length} 条检索排除版本：${scope.exclusions.map((entry) => `${entry.exclusionId} / ${entry.revisionId} / ${entry.version}`).join('；')}` }))] };
}

/**
 * The Task Drawer's plan projection (Issue #418, plan slice S72; editor-surfaces §6 ③, V2-UX-PLAN-001 to
 * 012, TASK-030, TASK-039/040, LAYER-002, MODEL-013/014): one projection for the three Task kinds that
 * hold a plan today — J-03's fixed task, the baseline analysis and a Review Run.
 *
 * It is digest-neutral by construction. Every builder here is a pure function of a projection the kind's
 * own store already produces, of the blocks of the Task Input revision that plan froze, and of the Book's
 * title: nothing is written, and no stored byte is relabelled. What a record says in the engineer's words
 * — a stored diff's label, a stored step list, a named non-effect — stays in the technical layer exactly as
 * it is stored, and the editor's words beside it are derived here from the field key or the state that
 * record carries (S72 D2, D7, D8).
 *
 * Since Issue #420 (plan slice S74a) each plan also says what the drawer's authorization bar offers —
 * `start` — read from the same records: whether 开始任务 dispatches, only records, or waits on a changed
 * plan or a model connection, and the exact digests one activation binds. Reading it authorizes nothing.
 */

export class TaskPlanError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TaskPlanError';
  }
}

function requirePlan(condition: unknown, message: string): asserts condition {
  if (!condition) throw new TaskPlanError('TASK_PLAN_UNAVAILABLE', message);
}

// ---- the words every kind shares --------------------------------------------------------------------

/** V2-UX-PLAN-005's statement when no participation is expected during a Run. */
export const NO_PARTICIPATION = '预计无需中途参与';
/** The send summary of a launch that connects to no model service (S72 D7). */
export const NOTHING_SENT = '本环境不连接模型服务，不会发送任何内容';
/** V2-UX-MODEL-013's exact wording for the default Run Budget Ceiling state. */
export const BUDGET_NOT_SET = '未设置任务预算上限';
/** V2-UX-MODEL-014: an unknown Provider Account Limit is said to be unknown, never given a value. */
export const ACCOUNT_LIMIT_UNKNOWN = '未知 · 提供方未返回';
/** ⑤'s 账户限额 once the provider's limit stopped the Run (Issue #51, S16b; MODEL-018): what the provider said. */
export function accountLimitReached(condition: string): string {
  return `已达到 · ${condition}`;
}
/**
 * 结果待确认 (Issue #51, S16c; CTRL-007, COPY-009, interaction-spec §807, §1036): the pill of a Run stopped on sent requests
 * whose results cannot be known — never 任务已中断 · 可续行 nor 已取消. Only Runs recorded before #1080 carry that stop, and
 * it reads as the per-unit state 该单元结果未知 (ADR 0095 §2).
 */
export const OUTCOME_UNKNOWN_STATE = { key: 'outcome-unknown', label: '该单元结果未知' } as const;
/**
 * Why 结果待确认 offers no 改计划重做 (Issue #51, S16c; CONT-011 lists Redo among the blocked repeats): the editor settles the
 * uncertainty first with 取消任务, which keeps each such range as its own gap; a redo after that discloses the resend.
 */
export const OUTCOME_UNKNOWN_NO_REDO = '结果待确认：先取消任务，确定这次运行到此为止；之后才能重新开始。';
/**
 * A Task that recomputes ranges whose earlier request's result could not be known (Issue #51, S16c; CONT-011): it names them,
 * says the earlier request may already have been processed and billed, and that this Task sends it again — under the fresh
 * authorization 开始任务 gives.
 */
export function resendDisclosure(units: ReadonlyArray<number>): string {
  return `第 ${units.join('、')} 个阅读范围上一次的请求已发出、结果未知，可能已被模型服务处理并计费；这项任务会再发一次它的请求，开始任务即重新授权这次发送。`;
}
/**
 * A Review Run whose categories send again ranges an earlier Run of the same category left 结果待确认 (Issue #757; CONT-011):
 * each category by name with its ranges, then the same statement as `resendDisclosure`.
 */
export function categoryResendDisclosure(entries: ReadonlyArray<{ category: string; units: ReadonlyArray<number> }>): string {
  const named = entries.map((entry) => `「${entry.category}」第 ${entry.units.join('、')} 个`).join('，');
  return `${named}阅读范围上一次的请求已发出、结果未知，可能已被模型服务处理并计费；这项任务会再发一次它们的请求，开始任务即重新授权这次发送。`;
}
/**
 * A plan of a kind that keeps no progress with the ranges it sends again whose earlier request's result could not be known
 * (Issue #757; CONT-011), named in its Plan Preview as the baseline's are; the plan as it was when there are none.
 */
export function withResend(plan: TaskPlanProjection, units: ReadonlyArray<number>): TaskPlanProjection {
  return units.length === 0 ? plan : { ...plan, resend: { units: [...units], statement: resendDisclosure(units) } };
}
/** No Run has measured a duration this estimate could stand on. */
export const DURATION_UNKNOWN = '暂无可靠估计';
const NO_USAGE = '不发送，没有模型用量';
const PRODUCTION_UNSET_USAGE = '发送到所选模型服务；模型用量按实际调用记录，未设任务运行预算上限';
type PlannedExecutionRoute = NonNullable<BaselineAnalysisProjection['providerResolutionPlan']>['executionRoute'];
export function isRemoteExecutionRoute(route: PlannedExecutionRoute): route is Extract<PlannedExecutionRoute, { endpoint: string }> {
  return MODEL_SERVICE_ROUTES.some((remote) => remote === route.kind);
}
function liveDecision(pin: ProviderProcessingPin): string {
  const label = pin.operationalScope === 'ordinary-production' ? '本地正式生产' : '开发者实时';
  return `${label}（${pin.operationalScope} · ${pin.version}）：实时传输受运行边界约束`;
}
const NOT_READ = '其他图书；来源材料（来源版本仅作血缘证据，不属于可读范围）';
/**
 * `这些一变就先停下来问你` (PLAN-004, PLAN-012): the three groups the authorization rules fix, each locked.
 * The first names the procedure too, because the authority-bearing artifact pin is one of the fields
 * whose change suspends a plan and nothing authority-bearing reads one step away (LAYER-002).
 */
export const LOCKED_BOUNDARY = ['要做的事、处理范围、参考范围与所用工序', '模型服务、发送内容类别、预算上限', '结果类型、受控动作'] as const;
/** `运行中 AI7 可以自己调整`: the one adaptation class the analysis ledgers declare (`safe-retry`). */
const SAFE_RETRY_ADAPTATION = PLAN_EDIT_ADAPTATION_LABELS['safe-retry'];
/**
 * Why a baseline analysis plan takes no edit now (Issue #419, V2-UX-PLAN-011): its key content changed, which
 * 重新确认计划 settles first — the editor's pending edits are kept for the version it writes — or its Run began.
 */
export const PLAN_EDIT_DRIFT_REASON = '计划的关键内容已变化：先重新确认计划，你的改动会保留';
export const PLAN_EDIT_STARTED_REASON = '任务已经开始，计划不能再改';
/** A plan the editor cannot edit because its kind keeps no plan versions. */
const NOT_EDITABLE: TaskPlanProjection['edit'] = { editable: false, reason: null, lastEdit: null, planEnvelopeDigest: null, budget: null };

/** 已停止 · 预算已达上限 (Issue #51, S16a; editor-surfaces §6 状态): the pill of a Run the Run Budget Ceiling stopped. */
export const BUDGET_REACHED_STATE = { key: 'budget-reached', label: '已停止 · 预算已达上限' } as const;
/** 模型服务账户限额 (Issue #51, S16b; interaction-spec §702, §1566): the pill of a Run the provider's account limit stopped. */
export const ACCOUNT_LIMIT_STATE = { key: 'account-limit', label: '模型服务账户限额' } as const;
/** §10's editorial 不会做: the technical half reads in 查看技术详情. */
const EDITORIAL_NOT_DO = ['不会直接修改稿件', '不导出或发布', '不存里程碑版本'] as const;

const ROLE_LABELS: Readonly<Record<string, string>> = { 'Main Editorial Role': '主编辑角色' };
/** The provider's name beside a model id, by route: the provider documents' display names (ADR 0073 §2), never a hand-written switch. */
const PROVIDER_LABELS: Readonly<Record<string, string>> = CONFIGURED_PROVIDER_LABELS;
const OUTBOUND_LABELS: Readonly<Record<string, string>> = { 'public-or-synthetic': '公开或合成材料' };

/** A count with its thousands grouped, the same text on every host: the projection never reads a locale. */
export function groupedCount(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}

function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

/** The frozen search source by name: a saved service, or the search the model brings itself. */
function webSearchLabel(backend: import('../shared/protocol.js').FrozenWebToolsBackend): string {
  return SEARCH_BACKENDS.find((entry) => entry.id === backend.backendId)?.displayName ??
    (backend.selectionSource === 'model-channel' ? `${researchModelChannelLabel(backend)} 自带搜索` : backend.backendId);
}

function providerLabel(providerId: string): string {
  return PROVIDER_LABELS[providerId] ?? providerId;
}

/** Editorial display only: reads the plan's frozen route and never changes stored plan bytes. */
export function planModelDestination(route: { kind: string; model: string; reasoningEffort?: string | null }): string {
  return `${providerLabel(route.kind)} · ${markModelLabels({ route: route.kind, model: route.model,
    ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }) }).modelLabel}`;
}

function outboundLabel(category: string): string {
  return OUTBOUND_LABELS[category] ?? category;
}

export function budgetCeilingLabel(ceiling: RunBudgetCeilingState): string {
  return ceiling === 'unset' ? BUDGET_NOT_SET : `任务运行预算上限：${groupedCount(ceiling.maxTotalTokens)} tokens`;
}

// ---- 默认执行规则 (Issue #421, plan slice S75) -----------------------------------------------------------------

/** `设为快速开始默认…` where the plan's kind takes no rule: shown, disabled, with the reason (S75 D3). */
export function noDefaultRule(reason: string): TaskPlanDefaultRuleProjection {
  return { canSet: false, reason, planEnvelopeDigest: null, current: null, binds: [], startedBy: null };
}
/** J-03's fixed Task is only ever recorded (ADR 0055): there is nothing a rule could start. */
export const FIXED_TASK_NO_RULE = '这项固定任务只记录运行，不能设为快速开始默认。';
/** A Review Run's quick start stays unavailable (S75 D3). */
export const REVIEW_RUN_NO_RULE = '审阅还不能设为快速开始默认：每次审阅都先看计划，再开始审阅。';

/**
 * What a rule set from a plan binds, in the editor's words: the confirmation of `设为快速开始默认…` lists exactly
 * these rows, and 知识库 › 工序与规则 lists them again for the rule in force.
 */
export function defaultRuleBindingRows(
  binding: DefaultExecutionRuleBinding,
  procedure = '基线分析',
  /** What a writing rule covers — its one house type (#701 re-review P2-1) — listed last; a baseline rule lists none. */
  covers: string | null = null,
): ReadonlyArray<{ label: string; value: string }> {
  const provider = binding.providerBinding;
  const pin = binding.artifactPin;
  return [
    { label: '模型服务', value: `${providerLabel(provider.providerId)} · ${provider.modelId}（凭据引用 ${provider.credentialReference}）` },
    { label: '工序', value: `${procedure} · ${pin.identity} ${pin.version}（方案修订 ${pin.sidecarRevision}）` },
    { label: '预算上限', value: budgetCeilingLabel(binding.runBudgetCeiling) },
    { label: '发送内容类别', value: outboundLabel(binding.outboundDataCategory) },
    { label: '会得到', value: binding.expectedOutcome },
    ...(covers === null ? [] : [{ label: '适用于', value: covers }]),
  ];
}

/**
 * The Provider Processing pin exactly as the plan has always read it: `development-ci · v1 · 拒绝 · 0 次实时传输`
 * is the reading J-03 pins; a future scope's pin reads faithfully instead of repeating that constant.
 */
export function pinReading(pin: ProviderProcessingPin): string {
  return `${pin.operationalScope} · ${pin.version} · ${pin.decision === 'deny' ? '拒绝' : pin.decision} · ${pin.authorizedLiveTransmissionCount} 次实时传输`;
}

// ---- the range a plan reads ---------------------------------------------------------------------------

const MAX_HEADING_GRAPHEMES = 40;

/** What one block range of a Task Input revision holds: its graphemes and the chapter headings inside it. */
export interface RangeReading {
  /** `null` reads the whole revision. */
  readonly range: BaselineAnalysisSelectedRange | null;
  readonly graphemes: number;
  readonly headings: ReadonlyArray<string>;
}

function boundedHeading(text: string): string {
  const trimmed = text.trim();
  return graphemeCount(trimmed) <= MAX_HEADING_GRAPHEMES ? trimmed : `${sliceGraphemes(trimmed, 0, MAX_HEADING_GRAPHEMES - 1)}…`;
}

/** Sum the graphemes of a range of the revision's blocks and collect its headings; `null` reads the whole. */
export function readRange(blocks: ReadonlyArray<ManifestBlockInput>, range: BaselineAnalysisSelectedRange | null): RangeReading {
  const inside = range === null ? blocks : blocks.filter((block) => block.position >= range.startPosition && block.position <= range.endPosition);
  return {
    range,
    graphemes: inside.reduce((total, block) => total + block.graphemes, 0),
    headings: inside.filter((block) => block.kind === 'heading').map((block) => boundedHeading(block.text)).filter((text) => text.length > 0),
  };
}

/** 位置 (S72 D5): the chapter headings the range holds, `第 a–b 段` when it holds none, and `全书` for the whole. */
export function positionLabel(reading: RangeReading): string {
  if (reading.range === null) return '全书';
  const first = reading.headings[0];
  const last = reading.headings.at(-1);
  if (first === undefined || last === undefined) return `第 ${reading.range.startPosition}–${reading.range.endPosition} 段`;
  return first === last ? `「${first}」` : `「${first}」至「${last}」`;
}

// ---- the plan's key content, relabelled by field key (D8) -------------------------------------------------

/** The editor's name for each field a stored Plan Revision diff names; the stored label stays in the record. */
export const DRIFT_FIELD_LABELS: Readonly<Record<string, string>> = {
  selectedPolicyIdentity: '已选处理策略身份',
  localFixtureProfile: '本地夹具配置',
  'providerBinding.providerId': '模型服务 · 提供方',
  'providerBinding.modelId': '模型服务 · 模型',
  'providerBinding.adapterRevision': '模型服务 · 接入修订',
  'providerBinding.configurationRevision': '模型服务 · 配置修订',
  'providerBinding.credentialReference': '模型服务 · 连接',
  'artifactPin.identity': '所用工序 · 方案',
  'artifactPin.version': '所用工序 · 方案版本',
  'artifactPin.nativeCarrierSha256': '所用工序 · 方案内容',
  'artifactPin.sidecarRevision': '所用工序 · 权限规则版本',
  'artifactPin.sidecarSha256': '所用工序 · 权限规则内容',
  selectedRange: '处理范围',
  predecessorRevision: '要更新的那一份分析',
  runBudgetCeiling: '预算上限',
  outboundDataCategory: '发送内容类别',
  expectedOutcome: '会得到的结果',
  'reusePlan.counts': '重新分析与沿用的阅读范围',
  // The editor's own edits (Issue #419): a step left out, an adaptation withdrawn.
  'steps.assurance-sampling': `步骤 · ${PLAN_EDIT_STEP_LABELS['assurance-sampling']}`,
  'adaptations.safe-retry': '可以自己调整 · 安全地再试一次',
  // A factual-review Task's Evidence Assurance Level (Issue #901).
  evidenceAssuranceLevel: '证据保证级别',
};

/** Why a level below the Factual Verification Policy minimum is not offered (EASSURE-008); the requirement, never policy code. */
export function assuranceLevelPolicyRequirement(minimum: EvidenceAssuranceLevel): string {
  return `事实核查政策要求至少采用${EVIDENCE_ASSURANCE_LEVEL_LABELS[minimum]}，不能选更低的级别。`;
}

/**
 * The Evidence Assurance Level selector of a factual-review Task (Issue #901; EASSURE-001, EASSURE-008): the level the version
 * shown freezes, each option with its one-line consequence, and an option below the policy minimum disabled with the concrete
 * requirement. It names no model, provider or quality ladder (EASSURE-013).
 */
export function assuranceSelector(
  level: EvidenceAssuranceLevel,
  edit: Pick<TaskPlanProjection['edit'], 'editable' | 'reason'>,
  minimum: EvidenceAssuranceLevel | null,
): NonNullable<TaskPlanProjection['edit']['assurance']> {
  const order: Readonly<Record<EvidenceAssuranceLevel, number>> = { quick: 0, standard: 1, strict: 2 };
  return {
    level,
    settable: edit.editable,
    reason: edit.reason,
    options: EVIDENCE_ASSURANCE_LEVELS.map((option) => {
      const below = minimum !== null && order[option] < order[minimum];
      return { level: option, label: EVIDENCE_ASSURANCE_LEVEL_LABELS[option], consequence: EVIDENCE_ASSURANCE_LEVEL_CONSEQUENCES[option],
        disabled: below, requirement: below ? assuranceLevelPolicyRequirement(minimum!) : null };
    }),
  };
}

function countsReading(counts: AnalysisReusePlanCounts): string {
  return `重新分析 ${counts.recomputed} 个，沿用 ${counts.reused} 个`;
}

function driftValue(field: string, value: PlanRevisionDiffValue, blocks: ReadonlyArray<ManifestBlockInput>): string {
  if (value === null) return '无';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return field === 'outboundDataCategory' ? outboundLabel(value) : value;
  if ('startPosition' in value) {
    const reading = readRange(blocks, value);
    return `${positionLabel(reading)} · ${groupedCount(reading.graphemes)} 字`;
  }
  if ('revisionId' in value) return `第 ${value.ordinal} 份分析`;
  if ('providerProcessingVersion' in value) return `Provider Processing ${value.providerProcessingVersion} · 策略集 ${value.activePolicySetVersion}`;
  if ('schema' in value) return `本地夹具 ${value.policyVersion} · 策略集 ${value.activePolicySetVersion} · ${value.kind === 'legacy'
    ? `兼容配置 ${value.registeredProfile}` : `规则 ${value.ruleId}`}`;
  if ('kind' in value) return budgetCeilingLabel(value);
  return countsReading(value);
}

/** One stored diff entry in the drawer's words, read by its field key and never by its stored label. */
export function driftEntry(entry: PlanRevisionDiffEntryProjection, blocks: ReadonlyArray<ManifestBlockInput>): TaskPlanDriftEntryProjection {
  return {
    field: entry.field,
    label: DRIFT_FIELD_LABELS[entry.field] ?? entry.field,
    prior: entry.field === 'runBudgetCeiling' && entry.prior === 'unset' ? BUDGET_NOT_SET : driftValue(entry.field, entry.prior, blocks),
    proposed: entry.field === 'runBudgetCeiling' && entry.proposed === 'unset' ? BUDGET_NOT_SET : driftValue(entry.field, entry.proposed, blocks),
    materiality: entry.materiality,
  };
}

// ---- the authorization bar (Issue #420, plan slice S74a; editor-surfaces §6 常驻授权条) ------------------

/**
 * What the bar offers once the Task has been started (AUTH-007): nothing to bind, only the Run's state.
 * `needsModelConnection` still says what the route is, so a reader never has to infer it from the state.
 */
function startedBar(needsModelConnection: boolean): TaskPlanStartProjection {
  return { readiness: 'started', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null };
}

/** 模型未连接 (editor-surfaces §6 状态, §10): the pill of a plan whose route cannot reach its model service now. */
export const MODEL_UNCONNECTED_STATE = { key: 'unconnected', label: '模型未连接' } as const;

/**
 * Route-aware readiness (S74a A3; V2-UX-AUTH-005, MODEL-008, OFF-009): a plan whose route sends to a model
 * service can start only while the credential that route resolves is present. `credential` is what the
 * service found — the readiness check dispatch makes, with the value resolved and discarded — or `null`
 * when the launch holds no such credential at all. A plan whose route sends nothing, one already started,
 * and one whose key content changed read exactly as they came. The blocker is the Run's, never the
 * plan's: `drift` and every frozen fact stay as they were, so a missing credential invents no revision.
 */
export function withConnectionReadiness(plan: TaskPlanProjection, credential: 'present' | 'missing' | null): TaskPlanProjection {
  if (!plan.start.needsModelConnection || credential === 'present' || plan.start.readiness !== 'ready') return plan;
  return {
    ...plan,
    state: { ...MODEL_UNCONNECTED_STATE },
    start: { ...plan.start, readiness: 'needs-connection', planEnvelopeDigest: null, categoryDigests: [] },
  };
}

/** 离线 (editor-surfaces §6 状态): the pill of a plan whose route reaches its model over a network this device lacks now. */
export const OFFLINE_STATE = { key: 'offline', label: '离线' } as const;

/**
 * Connectivity readiness (Issue #502, plan slice S74b; V2-UX-AUTH-002, AUTH-005, OFF-004): a plan that could
 * start now, and whose route reaches its model service over the network, reads 离线 while this device has no
 * network. 联网后开始任务 then binds exactly the digests 开始任务 would, and the Run waits for Reconnect
 * Preflight. A missing credential is decided first — 模型未连接 is fixed in 设置, never waited out — and
 * nothing frozen moves: the reading is the device's, never the plan's, so it invents no revision (OFF-009).
 */
export function withConnectivityReadiness(plan: TaskPlanProjection, reachesNetwork: boolean, connectivity: Connectivity): TaskPlanProjection {
  if (!reachesNetwork || connectivity === 'online' || plan.start.readiness !== 'ready') return plan;
  return { ...plan, state: { ...OFFLINE_STATE }, start: { ...plan.start, readiness: 'offline' } };
}

/**
 * What a Run in Connectivity Wait waits for (OFF-006, OFF-009): the network, a model connection the editor
 * must fix in 设置, or the one execution slot — or nothing any more, when the next Reconnect Preflight will
 * admit it (正在排队, AUTH-007). Each is its own words, so a wait never reads as a pause, as activity, or as
 * the plan having changed.
 */
/**
 * A Run in Connectivity Wait, by what it waits for. Online with every place taken it holds no place in the governor's
 * queue — the next Reconnect Preflight that finds one free admits it, and a later start can take that place first — so
 * it never reads 等待运行名额, which says a place in that queue (Issue #632; V2-UX-CONC-007).
 */
export const WAITING_LABELS = { network: '等待网络', connection: '需要处理模型连接', slot: '已联网 · 名额已满', admitting: '正在排队' } as const;
export type WaitingFor = keyof typeof WAITING_LABELS;

/** The waiting Run's pill, in the words of what it waits for now; any other plan reads exactly as it came. */
export function withWaitingReason(plan: TaskPlanProjection, waitingFor: WaitingFor): TaskPlanProjection {
  if (plan.state.key !== 'waiting') return plan;
  return { ...plan, state: { key: 'waiting', label: WAITING_LABELS[waitingFor] } };
}

/**
 * 重新确认计划's request for a baseline Task whose key content changed: the same Task Intent's goal, its
 * mode, and — for 重新分析所选范围 — the range the pending revision proposes, exactly as ②A sent it before
 * the action moved into the bar.
 */
function reconfirmRequest(projection: BaselineAnalysisProjection, revision: BaselineAnalysisPlanRevisionProjection): TaskPlanStartProjection['reconfirm'] {
  const intent = projection.taskIntent!;
  return {
    goal: intent.goal,
    update: intent.mode === 'first-baseline'
      ? null
      : { mode: intent.mode, selectedRange: intent.mode === 'reanalyze-range' ? revision.proposed.selectedRange : null },
  };
}

/** The bar of the Book's baseline analysis Task: the ledger's own `canAuthorize` and `canReconfirmPlan`, read. */
function baselineStart(projection: BaselineAnalysisProjection, planEnvelopeDigest: string): TaskPlanStartProjection {
  const route = projection.providerResolutionPlan!.executionRoute;
  const needsModelConnection = isRemoteExecutionRoute(route);
  if (projection.authorization !== null) return startedBar(needsModelConnection);
  const revision = projection.planRevision;
  if (!projection.actions.canAuthorize) {
    return {
      readiness: 'changed',
      needsModelConnection,
      planEnvelopeDigest: null,
      categoryDigests: [],
      reconfirm: revision !== null && projection.actions.canReconfirmPlan ? reconfirmRequest(projection, revision) : null,
    };
  }
  return { readiness: route.kind === 'none' ? 'no-route' : 'ready', needsModelConnection, planEnvelopeDigest, categoryDigests: [], reconfirm: null };
}

// ---- J-03's fixed task ----------------------------------------------------------------------------------

/**
 * The plan of J-03's fixed task: one Task per Book that is only ever recorded, never dispatched. Its steps
 * are what preparing and authorizing it actually do (D7); the three analysis steps its Execution Plan
 * stores are the record's own words and read in the technical layer, because this Task never runs them.
 */
export function fixedTaskPlan(input: {
  projection: TaskAuthorizationProjection;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
}): TaskPlanProjection {
  const { projection, bookTitle } = input;
  const intent = projection.taskIntent;
  const checkpoint = projection.checkpoint;
  const manuscriptPin = projection.manuscriptPin;
  const sourceScope = projection.runSourceScope;
  const artifact = projection.artifactPin;
  const provider = projection.providerResolutionPlan;
  const plan = projection.executionPlan;
  const envelope = projection.planEnvelope;
  requirePlan(intent !== null && checkpoint !== null && manuscriptPin !== null && sourceScope !== null && artifact !== null &&
    provider !== null && plan !== null && envelope !== null, '这项任务还没有准备计划。');
  const whole = readRange(input.blocks, null);
  const pin = provider.providerProcessing;
  const recorded = projection.state === 'authorized';
  return {
    bookId: projection.bookId,
    kind: 'fixed-task',
    ref: intent.taskIntentId,
    state: recorded ? { key: 'recorded', label: '已记录 · 未派发' } : { key: 'ready', label: '尚未开始' },
    planVersion: null,
    goal: {
      sentence: intent.goal,
      chips: { book: bookTitle, position: '全书', selectedGraphemes: whole.graphemes, taskInputRevision: checkpoint.revisionLabel, procedure: '固定任务' },
      savedForEdits: checkpoint.createdForDirtyJournal,
    },
    scope: {
      process: `《${bookTitle}》全书 · ${groupedCount(whole.graphemes)} 字 · 任务输入修订版 ${checkpoint.revisionLabel}`,
      reference: [],
      send: '不发送任何内容',
      notRead: NOT_READ,
    },
    steps: [
      { id: 'task-input', label: '准备任务输入', result: `任务输入修订版 ${checkpoint.revisionLabel}`, removable: false, removed: false },
      { id: 'record-run', label: '记录运行（不派发）', result: '运行记录', removable: false, removed: false },
    ],
    participation: { during: NO_PARTICIPATION, after: null },
    service: {
      role: roleLabel(provider.role),
      provider: providerLabel(provider.providerId),
      decision: pin.decision === 'deny'
        ? `远程模型服务被拒绝（${pin.operationalScope} · ${pin.version}：0 次实时传输）；这项任务只记录，不派发`
        : `远程模型服务在 ${pin.operationalScope} · ${pin.version} 下仅限资格；这项任务只记录，不派发`,
      send: NOTHING_SENT,
      sendCategory: outboundLabel(provider.outboundDataCategory),
      usage: NO_USAGE,
      usageIsCeiling: false,
      duration: DURATION_UNKNOWN,
      budgetCeiling: budgetCeilingLabel(provider.runBudgetCeiling),
      accountLimit: ACCOUNT_LIMIT_UNKNOWN,
    },
    estimate: taskEstimate({ parts: 0, fewestRequests: 0, local: 'record' }),
    outcomes: ['一条运行记录：只记录这次运行授权，不派发，不产出重点清单'],
    notDo: {
      editorial: ['不会开始运行（只记录）', ...EDITORIAL_NOT_DO, '不读这本书以外的内容'],
      technical: [...projection.namedNonEffects],
    },
    boundary: { adaptable: [], askFirst: [...LOCKED_BOUNDARY] },
    edit: NOT_EDITABLE,
    drift: null,
    technical: [
      { key: 'task-intent', label: '任务意图', value: intent.taskIntentId },
      { key: 'expected-outcome', label: '预期结果类别', value: intent.expectedOutcome },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${checkpoint.revisionLabel} · ${checkpoint.revisionId} · ${checkpoint.revisionDigest}` },
      { key: 'task-input-checkpoint', label: '任务输入修订版用途', value: `${checkpoint.purpose} · ${checkpoint.createdForDirtyJournal ? '由已确认编辑创建' : '复用当前精确修订版'} · 修订日志序号 ${checkpoint.journalSequence}` },
      { key: 'readable-scope', label: '可读范围', value: `仅图书 ${sourceScope.bookId} · 主稿件 ${sourceScope.manuscriptId} · 任务输入修订版 ${sourceScope.taskInputRevision.revisionId} · ${sourceScope.taskInputRevision.revisionDigest}` },
      { key: 'source-evidence', label: '来源版本证据', value: `${sourceScope.sourceVersionEvidence.sourceVersionId} · 仅血缘证据，不属于可读范围` },
      { key: 'source-digest', label: '来源摘要', value: manuscriptPin.sourceDigest },
      { key: 'native-artifact', label: '原生构件', value: `${artifact.identity}@${artifact.version} · ${artifact.nativeCarrierSha256}` },
      { key: 'authority-sidecar', label: '权限侧车', value: `${artifact.sidecarIdentity} · Revision ${artifact.sidecarRevision} · ${artifact.sidecarSha256}` },
      { key: 'provider-binding', label: '模型提供方绑定', value: `${provider.providerId} · ${provider.modelId} · adapter r${provider.adapterRevision} · config r${provider.configurationRevision}` },
      { key: 'capabilities', label: 'AI7 能力', value: provider.capabilities.length === 0 ? '未声明' : provider.capabilities.join('、') },
      { key: 'fallback-chain', label: '已批准备用链', value: provider.approvedFallbackChain.length === 0 ? '未声明' : provider.approvedFallbackChain.join('、') },
      { key: 'credential-reference', label: '凭据引用', value: provider.credentialReference },
      { key: 'credential-readiness', label: '凭据就绪', value: `readiness ${provider.credentialReadiness}` },
      { key: 'outbound-category', label: '外发数据类别', value: provider.outboundDataCategory },
      { key: 'run-budget-ceiling', label: '任务运行预算上限', value: provider.runBudgetCeiling === 'unset' ? 'unset' : `${provider.runBudgetCeiling.maxTotalTokens} tokens` },
      { key: 'provider-processing', label: '模型服务数据处理策略', value: pinReading(pin) },
      { key: 'execution-steps', label: '计划步骤（记录）', value: plan.steps.join(' → ') },
      { key: 'effects', label: '受控动作', value: plan.effects.length === 0 ? '未声明' : plan.effects.join('、') },
      { key: 'stop-condition', label: '停止条件', value: plan.stopCondition },
      { key: 'dispatch', label: '派发状态', value: envelope.summary },
      { key: 'plan-envelope', label: '计划权限边界', value: envelope.digest },
      ...(projection.authorization === null ? [] : [
        { key: 'authorization', label: '运行授权', value: `${projection.authorization.authorizationId} · ${projection.authorization.origin} · ${projection.authorization.authorizedAt}` },
      ]),
      ...(projection.runRecord === null ? [] : [
        { key: 'run-record', label: '运行记录', value: `${projection.runRecord.runRecordId} · ${projection.runRecord.state} · ${projection.runRecord.recordedAt}` },
      ]),
    ],
    // ADR 0055: this Task is only ever recorded. Its route sends nothing, so it needs no credential, and its
    // record never enters the scheduler, a wait, or an automatic start.
    start: recorded || !projection.actions.canAuthorize
      ? startedBar(false)
      : { readiness: 'record-only', needsModelConnection: false, planEnvelopeDigest: envelope.digest, categoryDigests: [], reconfirm: null },
    defaultRule: noDefaultRule(FIXED_TASK_NO_RULE),
    runControl: null,
    redo: null,
    resend: null,
    unconfirmed: null,
    reprepare: null,
    clarifications: [],
    budgetStop: null,
  };
}

// ---- the baseline analysis ------------------------------------------------------------------------------

/** The baseline plan read without the Book's rules: nothing can be set from it here. */
const BASELINE_NO_RULE = '这份计划不能设为快速开始默认。';

/** The task sentence of each baseline mode in the editor's words; the stored goal reads in the technical layer. */
const BASELINE_GOAL_SENTENCES: Readonly<Record<string, string>> = {
  'first-baseline': '为这本书做基线分析：梗概、人物与名称、事件、关系、设定和各章',
  'sync-current': '把基线分析同步到当前稿件：只重新分析改动过的阅读范围，其余沿用上一份',
  'reanalyze-range': '重新分析所选范围，其余阅读范围沿用上一份',
  'reanalyze-book': '重新分析全书，不沿用以前的结果',
};

function baselineState(projection: BaselineAnalysisProjection, stopped?: BaselineStoppedRunFacts): TaskPlanProjection['state'] {
  const state = baselineStateOf(projection, stopped);
  return projection.run?.stopReason === undefined ? state : { ...state, stopReason: projection.run.stopReason };
}

function baselineStateOf(projection: BaselineAnalysisProjection, stopped?: BaselineStoppedRunFacts): TaskPlanProjection['state'] {
  switch (projection.state) {
    case 'prepared':
      return projection.planRevision !== null || (projection.update !== null && !projection.update.predecessorCurrent)
        ? { key: 'changed', label: '计划已变化' }
        : { key: 'ready', label: '尚未开始' };
    // 需要重新确认计划 (Issue #536; OFF-008): a waiting Run whose plan moved before it could start; any other block keeps
    // 派发前已阻止.
    case 'authorized-blocked':
      return projection.run?.blockedBy === 'plan-moved' ? { key: 'plan-moved', label: PLAN_MOVED_LABEL } : { key: 'blocked', label: '没有开始' };
    // Connectivity Wait (Issue #502): the label says what it waits for once the service has looked
    // (`withWaitingReason`); on its own the record says only that it waits for the network.
    case 'waiting':
      return { key: 'waiting', label: WAITING_LABELS.network };
    // 等待运行名额 (Issue #49, S14; CONC-007): authorized, and waiting on the governor for a place.
    case 'queued':
      return { key: 'queued', label: projection.authorization?.startWhen === 'idle' ? RUN_WAITING_IDLE_LABEL : RUN_QUEUED_LABEL };
    // A Run the editor cancelled before it ran anything keeps the dash of a cancelled wait (Issue #502); one it
    // cancelled after it began reading reads 已取消 in its own shape, and 正在取消 while it stops (Issue #422).
    case 'cancelled':
      return projection.run !== null && projection.run.transitions.some((transition) => transition.state === 'executing')
        ? { key: 'cancelled-after-start', label: '已取消' }
        : { key: 'cancelled', label: '已取消' };
    case 'cancelling':
      return { key: 'cancelling', label: '正在取消' };
    // 暂停 and 续行 (Issue #422, S76b; CTRL-001, CONT-014).
    case 'pausing':
      return { key: 'pausing', label: '正在暂停' };
    case 'paused':
      return { key: 'paused', label: projection.run?.stateLabel ?? '已暂停' };
    case 'resumable':
      // 模型服务账户限额 (Issue #51, S16b; RUN-012): its own words, never 任务已中断 · 可续行's.
      return stopped?.accountLimit != null ? { ...ACCOUNT_LIMIT_STATE }
        // 结果待确认 (Issue #51, S16c): its own words too.
        : stopped?.outcomeUnknown?.stopped === true ? { ...OUTCOME_UNKNOWN_STATE }
          : { key: 'resumable', label: '任务已中断 · 可继续' };
    // 任务等待你的说明 (Issue #422, S76d; CLAR-004): every unit the Run could read is read; it waits for the answer.
    case 'awaiting-clarification':
      return { key: 'awaiting-clarification', label: '任务等待你的说明' };
    case 'admitted':
      return { key: 'running', label: '正在排队' };
    case 'executing':
      return { key: 'running', label: '运行中' };
    case 'settled':
      return { key: 'settled', label: '已完成' };
    case 'failed':
      return { key: 'stopped', label: '运行失败' };
    // Run Budget Ceiling Reached (Issue #51, S16a; MODEL-016): interrupted, and its outcome names the ceiling.
    case 'interrupted':
      return projection.taskOutcome?.stop?.reason === 'run-budget-ceiling-reached' ? { ...BUDGET_REACHED_STATE } : { key: 'stopped', label: '已中断' };
    default:
      return { key: 'ready', label: '尚未开始' };
  }
}

/**
 * Whether the editor can edit the baseline analysis plan now, and the edit that made the version shown (Issue #419,
 * V2-UX-PLAN-011): a plan takes edits while it is prepared and unauthorized and no key-content change is pending.
 */
function baselinePlanEdit(
  projection: BaselineAnalysisProjection,
  ordinal: number,
  blocks: ReadonlyArray<ManifestBlockInput>,
  ceiling: RunBudgetCeilingState,
  developerLive: boolean,
): TaskPlanProjection['edit'] {
  const started = projection.authorization !== null;
  const drifted = projection.planRevision !== null;
  const madeBy = projection.planRevisions.find((entry) => entry.trigger === 'plan-edit' && entry.state === 'resolved' && entry.nextOrdinal === ordinal);
  const reason = started ? PLAN_EDIT_STARTED_REASON : drifted ? PLAN_EDIT_DRIFT_REASON : null;
  return {
    editable: !started && !drifted,
    reason,
    lastEdit: madeBy === undefined || madeBy.detectedAt === null
      ? null
      : { ordinal, recordedAt: madeBy.detectedAt, entries: madeBy.diff.map((entry) => driftEntry(entry, blocks)) },
    planEnvelopeDigest: started || drifted ? null : projection.planEnvelope?.digest ?? null,
    // 设置上限… (Issue #51, S16a; MODEL-015): set with the plan's other edits — never under developer-live (the frozen envelope's `providerStatus`), whose launch sets it.
    budget: { ceiling, settable: reason === null && !developerLive, reason: reason ?? (developerLive ? PLAN_CEILING_LAUNCH_REASON : null) },
  };
}

/** Shared drawer controls; kind-specific scope, outcomes and material disclosures stay on their own plan. */
export function withLedgerRunControls(
  plan: TaskPlanProjection,
  projection: BaselineAnalysisProjection,
  blocks: ReadonlyArray<ManifestBlockInput>,
  stopped?: BaselineStoppedRunFacts,
  developerLive = false,
  liveCancellation: BaselineCancellationRanges | null = null,
): TaskPlanProjection {
  const version = projection.planVersion;
  if (version === null || projection.providerResolutionPlan === null) return plan;
  const edits = version.edits;
  const run = projection.run;
  const impactWords = (lines: ReadonlyArray<string>): string[] => lines.map((line) => line.replace(CANCELLATION_NO_EFFECTS,
    plan.kind === 'review-run' ? '已经形成的审阅批注与修改建议会保留；取消不会撤回已完成的受控动作。'
      : '这项任务只形成草稿或建议，不会自动采用、改稿或发稿。').replace('这本书最新的分析', '这项任务最新的结果'));
  const budgetReached = run?.state === 'interrupted' && projection.taskOutcome?.stop?.reason === 'run-budget-ceiling-reached';
  const canRedo = run !== null && runBegan(run) &&
    (run.state === 'paused' || run.state === 'resumable' || run.state === 'cancelled' || budgetReached);
  const redo = !canRedo || plan.kind === 'fixed-task' || plan.kind === 'baseline-analysis' ? null : {
    summary: run.state === 'cancelled' || budgetReached ? [] : [
      ...impactWords(baselineCancellationImpact(run, null, stopped === undefined ? null : {
        unitsSettled: stopped.unitsSettled, unitsTotal: stopped.unitsTotal, bindingHolds: stopped.bindingHolds,
      })),
      '然后准备一项新任务；开始之前可以先改计划。新任务由你开始，不会自己运行。',
    ],
    prepare: { kind: plan.kind, ref: plan.ref, redoOf: run.runRecordId },
  };
  return {
    ...plan,
    state: run !== null && ['pausing', 'paused', 'resumable', 'awaiting-clarification', 'cancelling', 'cancelled'].includes(run.state)
      ? baselineState(projection, stopped) : plan.state,
    edit: baselinePlanEdit(projection, version.ordinal, blocks, projection.providerResolutionPlan.runBudgetCeiling,
      developerLive),
    boundary: {
      ...plan.boundary,
      adaptable: PLAN_EDITABLE_ADAPTATIONS.map((id) => ({
        id, label: PLAN_EDIT_ADAPTATION_LABELS[id], removable: true, movable: false,
        removed: edits.disallowedAdaptations.includes(id), askFirst: (edits.askFirstAdaptations ?? []).includes(id),
      })),
    },
    runControl: (() => {
      const control = baselineRunControl(projection, stopped, liveCancellation);
      return control === null ? null : { ...control, cancel: { ...control.cancel, impact: impactWords(control.cancel.impact) } };
    })(),
    redo,
    budgetStop: baselineBudgetStop(projection),
  };
}

type ReadUnit = { readonly unitOrdinal: number; readonly startPosition: number; readonly endPosition: number; readonly disposition: string };
type ReadManifest = { readonly units: ReadonlyArray<{ readonly ordinal: number; readonly overlapBlockIds: ReadonlyArray<string> }> };

/**
 * What a range Task reads (Issue #423 review, P2-1): each reading range it reads again, from the trailing paragraphs of the range
 * before it that it repeats as context to its own last paragraph, by block position at the Task Input revision.
 */
export function readSpans(units: ReadonlyArray<ReadUnit>, manifest: ReadManifest | null): Array<readonly [number, number]> {
  return units.filter((unit) => unit.disposition === 'recomputed').map((unit) => {
    const overlap = manifest?.units.find((candidate) => candidate.ordinal === unit.unitOrdinal)?.overlapBlockIds.length ?? 0;
    return [Math.max(1, unit.startPosition - overlap), unit.endPosition] as const;
  });
}

/** Spans in the words a plan names them by, merged where they meet or touch; `null` when there are none. */
export function readSpansLabel(spans: ReadonlyArray<readonly [number, number]>): string | null {
  const sorted = [...spans].sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  if (sorted.length === 0) return null;
  const merged: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return `段落 ${merged.map(([start, end]) => start === end ? `${start}` : `${start}–${end}`).join('、')}`;
}

/** The spans a frozen plan's records read again: its reuse or scope plan's recomputed units, with the manifest's overlap. */
function frozenReadSpans(components: Readonly<Record<string, unknown>>): Array<readonly [number, number]> {
  const plan = components['reuse-plan'];
  const manifest = components['coverage-manifest'];
  const units = typeof plan === 'object' && plan !== null ? (plan as { units?: unknown }).units : undefined;
  if (!Array.isArray(units)) return [];
  const manifestUnits = typeof manifest === 'object' && manifest !== null ? (manifest as { units?: unknown }).units : undefined;
  return readSpans(units as ReadonlyArray<ReadUnit>, Array.isArray(manifestUnits) ? { units: manifestUnits as ReadManifest['units'] } : null);
}

/**
 * The plan of the Book's baseline analysis Task. The range the chips name is the current plan version's —
 * the one `重新确认计划` froze last — never the range the Task Intent row first recorded (#288's visible
 * half): the plan version is the authority, and the intent row keeps what was first asked for.
 */
export function baselineAnalysisPlan(input: {
  projection: BaselineAnalysisProjection;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
  /** What the store read of the Book's rules for this plan (Issue #421); absent reads as a plan no rule can come from. */
  defaultRule?: TaskPlanDefaultRuleProjection;
  /** What the store read of the Task's stopped Run (Issue #422, S76b); absent while no Run of it is stopped. */
  stopped?: BaselineStoppedRunFacts;
  /** Exact already-recorded ranges for cancellation while execution still holds this Run. */
  liveCancellation?: BaselineCancellationRanges | null;
  /** What the Task's Run asked the editor, and the answers (Issue #422, S76d); absent reads as nothing asked. */
  clarifications?: ReadonlyArray<ClarificationFacts>;
  /** The ranges this Task sends again whose earlier result could not be known (Issue #51, S16c); absent reads as none. */
  resendUnits?: ReadonlyArray<number>;
}): TaskPlanProjection {
  const { projection, bookTitle, blocks } = input;
  const intent = projection.taskIntent;
  const checkpoint = projection.checkpoint;
  const manifest = projection.coverageManifest;
  const provider = projection.providerResolutionPlan;
  const plan = projection.executionPlan;
  const envelope = projection.planEnvelope;
  const version = projection.planVersion;
  requirePlan(intent !== null && checkpoint !== null && manifest !== null && provider !== null && plan !== null &&
    envelope !== null && version !== null, '这项分析还没有准备计划。');
  const range = version.materialInputs.selectedRange;
  const reading = readRange(blocks, range);
  const position = positionLabel(reading);
  const update = projection.update;
  const counts = update?.reusePlan?.counts ?? null;
  const units = manifest.units.length;
  const recomputed = counts?.recomputed ?? units;
  const reused = counts?.reused ?? 0;
  const route = provider.executionRoute;
  const remote = provider.remoteBinding;
  const live = isRemoteExecutionRoute(route);
  const ceiling = provider.runBudgetCeiling;
  const where = range === null ? '全书' : position;
  // 重新分析所选范围 names what it reads again (Issue #423 review, P2-1): the ranges holding the selection, never only the selection.
  const spans = range === null || update?.reusePlan == null ? null : readSpansLabel(readSpans(update.reusePlan.units, manifest));
  const revision = projection.planRevision;
  const boundary = envelope.boundary;
  const built: TaskPlanProjection = {
    bookId: projection.bookId,
    kind: 'baseline-analysis',
    ref: intent.taskIntentId,
    wording: { reference: update === null || update.predecessor === null ? []
      : [['上一份基线分析', { technical: `（第 ${update.predecessor.ordinal} 份，读的是 ${update.predecessor.manuscriptPin.revisionLabel}）` }]] },
    state: baselineState(projection, input.stopped),
    ...(projection.taskOutcome?.report && (projection.taskOutcome.classification === 'failed' || projection.taskOutcome.classification === 'completed-with-gaps')
      ? { runOutcome: { label: projection.taskOutcome.label, classification: projection.taskOutcome.classification,
        reason: projection.taskOutcome.report.failures.find((failure) => failure.code === 'NO_CLOSED_UNITS')?.reason
          ?? analysisRunSummary(projection.taskOutcome.report).reason } } : {}),
    planVersion: version.ordinal,
    goal: {
      sentence: intent.redoOf === null ? BASELINE_GOAL_SENTENCES[intent.mode] ?? intent.modeLabel : redoGoalSentence(counts),
      chips: { book: bookTitle, position, selectedGraphemes: reading.graphemes, taskInputRevision: checkpoint.revisionLabel, procedure: '基线分析' },
      savedForEdits: checkpoint.createdForDirtyJournal,
    },
    scope: {
      process: counts === null
        ? `《${bookTitle}》${where} · ${groupedCount(reading.graphemes)} 字 · ${units} 个阅读范围`
        : `《${bookTitle}》${where} · ${groupedCount(reading.graphemes)} 字 · 重新分析 ${recomputed} 个阅读范围${spans === null ? '' : `（${spans}）`}，沿用 ${reused} 个`,
      reference: update === null || update.predecessor === null
        ? []
        : [`上一份基线分析（第 ${update.predecessor.ordinal} 份，读的是 ${update.predecessor.manuscriptPin.revisionLabel}）`],
      send: live ? `所读阅读范围的稿件正文（${spans ?? `${recomputed} 个`}）${procedureInstructionSent(projection.planEnvelope?.procedureContent)}` : '不发送任何内容',
      notRead: NOT_READ,
    },
    // PLAN-011 (Issue #419): of the analysis's steps only 核对与抽检 can be left out with the result still formed.
    steps: [
      {
        id: 'units',
        label: counts === null ? '逐章读取' : spans === null ? `逐章读取（重新读取 ${recomputed} 个阅读范围，沿用 ${reused} 个）` : `逐章读取（重新读取 ${spans}，沿用其余 ${reused} 个阅读范围）`,
        result: '各章摘要',
        removable: false,
        removed: false,
      },
      { id: 'reduction', label: '汇总全书', result: '梗概与人物、事件、关系、设定', removable: false, removed: false },
      {
        id: 'assurance-sampling',
        label: PLAN_EDIT_STEP_LABELS['assurance-sampling'],
        result: '可信程度说明',
        removable: true,
        removed: version.edits.removedSteps.includes('assurance-sampling'),
      },
    ],
    participation: { during: boundary !== null && boundary.participation.expected ? boundary.participation.statement : NO_PARTICIPATION, after: null },
    service: {
      role: roleLabel(provider.role),
      provider: providerLabel(live ? route.kind : remote.providerId) + (provider.webToolsBackend === undefined ? '' : ` · 联网检索 · ${webSearchLabel(provider.webToolsBackend)}`),
      decision: researchDecisionLine(live
        ? liveDecision(remote.providerProcessing)
        : route.kind === 'none'
          ? '远程模型服务被拒绝，且没有可执行的本地路由；授权后会在派发前阻止'
          : `远程模型服务被拒绝（${remote.providerProcessing.operationalScope} · ${remote.providerProcessing.version}：0 次实时传输）；由 AI7 本地确定性模型适配器执行`, projection.taskOutcome?.report, provider.webToolsBackend),
      send: live ? `所读范围内的稿件正文发往 ${planModelDestination(route)}` : NOTHING_SENT,
      sendCategory: outboundLabel(provider.outboundDataCategory),
      // The ceiling the Run is held to, the launch's or the editor's (Issue #51, S16a), is a ceiling and never a prediction.
      // It is evaluated before each request (MODEL-016), so the turn under way when it is reached still counts: nothing
      // promises the Run stays under it, only that nothing more is sent once it is reached.
      usage: ceiling !== 'unset' ? `达到 ${groupedCount(ceiling.maxTotalTokens)} tokens 后不再发送新的请求（${units} 个阅读范围）` : live && remote.providerProcessing.operationalScope === 'ordinary-production' ? PRODUCTION_UNSET_USAGE : NO_USAGE,
      usageIsCeiling: ceiling !== 'unset',
      duration: DURATION_UNKNOWN,
      budgetCeiling: budgetCeilingLabel(ceiling),
      accountLimit: input.stopped?.accountLimit != null ? accountLimitReached(input.stopped.accountLimit.condition) : ACCOUNT_LIMIT_UNKNOWN,
    },
    outcomes: [
      update === null || update.predecessor === null
        ? '一份基线分析：梗概、人物与名称、事件、关系、设定和各章'
        : `新的一份基线分析，接在第 ${update.predecessor.ordinal} 份之后；之前的每一份原样保留`,
      '这次运行的运行报告',
    ],
    notDo: {
      editorial: [...EDITORIAL_NOT_DO, range === null ? '不读这本书以外的内容' : spans === null ? '不重新读取所选范围以外的正文' : `不重新读取${spans}以外的正文`, '不作事实判定'],
      technical: [...projection.namedNonEffects],
    },
    // The adaptation the kind declares, read against the envelope the version froze: withdrawn when the editor
    // said 不允许, which leaves it out of the envelope's split (Issue #419).
    boundary: {
      adaptable: boundary === null ? [] : PLAN_EDITABLE_ADAPTATIONS.map((adaptationClass) => {
        // Moved into 先问你 (Issue #422, S76d): out of the adaptable list, and into the split's own — never withdrawn.
        const askFirst = (boundary.askFirst ?? []).some((entry) => entry.adaptationClass === adaptationClass);
        return {
          id: adaptationClass,
          label: PLAN_EDIT_ADAPTATION_LABELS[adaptationClass],
          removable: true,
          removed: !askFirst && !boundary.adaptable.some((entry) => entry.adaptationClass === adaptationClass),
          movable: true,
          askFirst,
        };
      }),
      askFirst: [...LOCKED_BOUNDARY],
    },
    // The ceiling is the launch's only under developer-live (ADR 0070); a remote route in ordinary production lets the plan set it.
    edit: baselinePlanEdit(projection, version.ordinal, blocks, ceiling, envelope.providerStatus === 'remote-eligible-developer-live'),
    drift: revision === null ? null : {
      reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'],
      entries: revision.diff.map((entry) => driftEntry(entry, blocks)),
      // Issue #420 (S74a A4): 重新确认计划 is the drawer's own action now, in its authorization bar.
      resolution: projection.actions.canReconfirmPlan
        ? '重新确认计划后，新的计划版本才能开始。'
        : '要更新的那一份分析已不是最新的一份；请在「分析」里基于最新的一份重新准备。',
    },
    technical: [
      { key: 'task-intent', label: '任务意图', value: intent.taskIntentId },
      { key: 'mode', label: '更新方式', value: `${intent.modeLabel} · ${intent.mode}` },
      // CONT-013: a redo's link to the Run it redoes stays visible.
      ...(intent.redoOf === null ? [] : [{ key: 'redo-of', label: '改计划重做自', value: `运行 ${intent.redoOf.runRecordId} · 任务意图 ${intent.redoOf.taskIntentId}` }]),
      { key: 'goal', label: '固定任务目标', value: intent.goal },
      { key: 'expected-outcome', label: '预期结果类别', value: intent.expectedOutcome },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${checkpoint.revisionLabel} · ${checkpoint.revisionId} · ${checkpoint.revisionDigest}` },
      { key: 'task-input-checkpoint', label: '任务输入修订版用途', value: `${checkpoint.purpose} · ${checkpoint.createdForDirtyJournal ? '由已确认编辑创建' : '复用当前精确修订版'} · 修订日志序号 ${checkpoint.journalSequence}` },
      { key: 'coverage-manifest', label: '覆盖清单', value: `${units} 个分析单元 · ${manifest.sectionCount} 个结构段 · ${manifest.totalBlocks} 个段落 · ${manifest.totalGraphemes} 字素 · ${manifest.digest}` },
      { key: 'manifest-units', label: '分析单元', value: manifest.units.map((unit) => `单元 ${unit.ordinal} · 段落 ${unit.startPosition}–${unit.endPosition} · ${unit.graphemes} 字素`).join('；') },
      ...(range === null ? [] : [{ key: 'selected-range', label: '所选范围', value: `段落 ${range.startPosition}–${range.endPosition}` }]),
      ...(update === null || update.reusePlan === null ? [] : [
        { key: 'reuse-plan', label: '复用计划', value: `${update.reusePlanDigest ?? ''} · ${update.reusePlan.units.map((unit) => `单元 ${unit.unitOrdinal} ${unit.disposition}（${unit.reason}）`).join('；')}` },
        { key: 'reuse-plan-predecessors', label: '前一修订版单元去向', value: update.reusePlan.predecessorUnits.map((unit) => `单元 ${unit.unitOrdinal} ${unit.disposition}`).join('；') },
      ]),
      ...(update === null || update.predecessor === null ? [] : [
        { key: 'predecessor', label: '前一修订版', value: `Revision ${update.predecessor.ordinal} · ${update.predecessor.revisionId} · ${update.predecessor.digest}` },
      ]),
      { key: 'execution-route', label: '执行路由', value: route.kind === 'none'
        ? `none · ${route.reason}`
        : route.kind !== 'ai7-local-deterministic' ? `${route.kind} · ${route.model} · ${route.endpoint}` : `${route.kind} · ${route.model} · 夹具 ${route.fixtureIdentity} · ${route.fixtureSha256}` },
      { key: 'provider-binding', label: '模型提供方绑定', value: `${remote.providerId} · ${remote.modelId} · adapter r${remote.adapterRevision} · config r${remote.configurationRevision} · 凭据 ${remote.credentialReadiness}` },
      { key: 'credential-reference', label: '凭据引用', value: remote.credentialReference },
      { key: 'provider-processing', label: '模型服务数据处理策略', value: pinReading(remote.providerProcessing) },
      { key: 'outbound-category', label: '外发数据类别', value: provider.outboundDataCategory },
      { key: 'run-budget-ceiling', label: '任务运行预算上限', value: ceiling === 'unset' ? 'unset' : `${ceiling.maxTotalTokens} tokens` },
      { key: 'execution-steps', label: '计划步骤（记录）', value: plan.steps.join(' → ') },
      { key: 'reducer-stages', label: '归约阶段', value: plan.reducerStages.join(' → ') },
      { key: 'stop-condition', label: '停止条件', value: plan.stopCondition },
      { key: 'prompt-contract', label: '提示契约摘要', value: envelope.promptContractDigest },
      { key: 'behavior-composition', label: '行为组合摘要', value: envelope.behaviorCompositionDigest },
      { key: 'material-fields', label: '变化后必须暂停的字段', value: boundary === null ? '未记录' : boundary.material.map((entry) => entry.field).join('、') },
      { key: 'plan-versions', label: '计划版本', value: projection.planVersions.map((entry) => `版本 ${entry.ordinal} · ${entry.state} · ${entry.planEnvelopeDigest}`).join('；') },
      ...(projection.planRevisions.length === 0 ? [] : [
        { key: 'plan-revisions', label: '计划修订', value: projection.planRevisions.map((entry) => entry.label).join('；') },
      ]),
      { key: 'dispatch', label: '派发状态', value: envelope.summary },
      { key: 'plan-envelope', label: '计划权限边界', value: envelope.digest },
      ...(projection.authorization === null ? [] : [
        { key: 'authorization', label: '运行授权', value: `${projection.authorization.authorizationId} · ${projection.authorization.origin} · ${projection.authorization.authority} · ${projection.authorization.authorizedAt}` },
      ]),
      ...(projection.run === null ? [] : [
        { key: 'run-record', label: '运行记录', value: `${projection.run.runRecordId} · ${projection.run.state} · ${projection.run.recordedAt}` },
      ]),
      // 模型服务账户限额 (Issue #51, S16b): the refusal as AI7 classified it, one step below the bar's words.
      ...(input.stopped?.accountLimit == null ? [] : [{ key: 'account-limit', label: '模型服务账户限额', value: input.stopped.accountLimit.condition }]),
      // 结果待确认 (Issue #51, S16c): each unconfirmed range's outcome as AI7 classified it, one step below the bar's words.
      ...(input.stopped?.outcomeUnknown == null ? [] : [{
        key: 'outcome-unknown',
        label: '该单元结果未知',
        value: input.stopped.outcomeUnknown.units.map((unit) => `第 ${unit.unitOrdinal} 个阅读范围 · 已发送 ${unit.attempts} 次 · ${unit.reason}`).join('；'),
      }]),
    ],
    start: baselineStart(projection, envelope.digest),
    defaultRule: input.defaultRule ?? noDefaultRule(BASELINE_NO_RULE),
    runControl: baselineRunControl(projection, input.stopped, input.liveCancellation),
    redo: baselineRedo(projection, input.stopped),
    resend: baselineResend(input.resendUnits),
    unconfirmed: null,
    reprepare: baselineReprepare(projection),
    clarifications: baselineClarifications(projection, input.clarifications ?? [], input.stopped),
    budgetStop: baselineBudgetStop(projection),
  };
  return { ...built, estimate: ledgerPlanEstimate(built, { parts: recomputed, afterParts: units >= 2 ? 1 : 0, sampling: true, webSearch: provider.webToolsBackend !== undefined, ceiling: ceiling !== 'unset' }) };
}

/**
 * 需要重新确认计划 of a ledger Task of a kind with no 重新准备 in the drawer (Issue #760, S74c; OFF-008): the reasons Reconnect
 * Preflight recorded, which the bar states beside the way to the kind's own surface. Every other plan reads as it came.
 */
export function withPlanMovedReason(plan: TaskPlanProjection, blockedReasons: ReadonlyArray<string> | null | undefined): TaskPlanProjection {
  if (plan.state.key !== 'plan-moved' || plan.reprepare !== null) return plan;
  return { ...plan, planMovedReason: blockedReasons === null || blockedReasons === undefined || blockedReasons.length === 0 ? PLAN_MOVED_LABEL : blockedReasons.join(' ') };
}

/**
 * 重新准备 (Issue #536; V2-UX-OFF-008): a waiting Run blocked because the plan its authorization bound moved never ran, and a
 * Task Intent holds one Run, so the Plan Revision and renewed Run Authorization OFF-008 routes through are a new
 * preparation of the Task it was — the same goal over the same range — whose plan the editor reads before starting it.
 */
function baselineReprepare(projection: BaselineAnalysisProjection): TaskPlanReprepareProjection | null {
  const run = projection.run;
  if (run === null || run.state !== 'blocked-before-dispatch' || run.blockedBy !== 'plan-moved') return null;
  const update = projection.update === null ? null : { mode: projection.update.mode, selectedRange: projection.update.selectedRange };
  return {
    reason: run.blockedReasons === null || run.blockedReasons.length === 0 ? PLAN_MOVED_LABEL : run.blockedReasons.join(' '),
    prepare: { goal: update === null ? BASELINE_ANALYSIS_TASK_GOAL : BASELINE_ANALYSIS_MODE_GOALS[update.mode], update },
  };
}

// ---- AI7 初评 (Issue #429, plan slice S81b1) -----------------------------------------------------------------------

/** An analysis Task's state in the drawer's own words, for a surface that names it beside the drawer (评估's AI7 初评). */
export function analysisTaskStateLabel(projection: InitialEvaluationProjection): string {
  return baselineState(projection as unknown as BaselineAnalysisProjection).label;
}

const INITIAL_EVALUATION_NO_RULE = 'AI7 初评还不能设为快速开始默认：每次初评都先看计划，再开始。';
const INITIAL_EVALUATION_GOAL_SENTENCES: Readonly<Record<InitialEvaluationTaskMode, string>> = {
  'evaluation-first': '按本社评估方案为这本书做 AI7 初评：各评分项的初评分数与评语，供你打分时参考',
  'evaluation-again': '重新做 AI7 初评：按当前稿件重读全书，重新给出各评分项的初评分数与评语',
};

/** Evaluation's optional background references: preserve every no-reference projection byte. */
export function evaluationMaterialPlan(plan: TaskPlanProjection, materials: ReadonlyArray<TaskMaterialReading>, refusedLive = false): TaskPlanProjection {
  if (materials.length === 0) return plan;
  const refusal = materials.find((material) => material.refusal !== null)?.refusal ?? null;
  const names = materials.map(({ source }) => `《${source.title}》`).join('、');
  // Under developer-live a plan listing references cannot start: say nothing would be sent, as 审阅's plan does (#782, #795).
  const sending = refusedLive
    ? '不发送任何内容；这份计划列了资料库资料，当前运行范围不能把它们发送给模型，这份计划不能开始'
    : plan.scope.send === '不发送任何内容'
    ? `不发送任何内容；资料库资料${names}的提取文字也只在本机读取，只参照，不照抄`
    : `${plan.scope.send}；资料库资料${names}的提取文字随稿件一并发往，只参照，不照抄`;
  // 初评 has no 定稿 of its own, so it says what references never override there (Issue #795 item 3): the 初评's own scores,
  // comments and conclusion, not a 定稿's. 审稿意见 drafts from the 定稿 record and keeps that wording.
  const background = plan.kind === 'initial-evaluation'
    ? '资料库资料只提供背景，不改变本社评估方案，也不覆盖初评的分数、评语与结论。'
    : '资料库资料只提供背景，不改变本社评估方案，也不覆盖定稿的分数、评语与结论。';
  return {
    ...plan,
    wording: { ...plan.wording, reference: [...(plan.wording?.reference ?? plan.scope.reference.map((line) => [line])), ...materials.map((material) => [taskMaterialReferenceLine(material)]), [background]] },
    state: refusal === null ? plan.state : { key: 'changed', label: refusal.code === 'MATERIAL_REFERENCE_UNAVAILABLE' ? '参考资料已撤回允许参考' : refusal.code === 'MATERIAL_INDEX_RECORD_INVALID' ? '参考资料的索引记录已损坏' : '参考资料已不在本机' },
    scope: { ...plan.scope, reference: [...plan.scope.reference, ...materials.map(taskMaterialReferenceLine), background], send: sending },
    notDo: { ...plan.notDo, editorial: plan.notDo.editorial.map((line) => line === '不读这本书以外的内容' ? '不读允许参考以外的资料' : line) },
    technical: [...plan.technical, { key: 'material-references', label: '资料库参考版本',
      value: materials.map(({ source }) => `《${source.title}》 · ${source.materialId} · 索引版本 ${source.indexDigest} · ${source.characters} 字`).join('；') }],
    start: refusal === null ? plan.start : { ...plan.start, readiness: 'changed', planEnvelopeDigest: null },
    drift: refusal === null ? plan.drift : { reasons: [...(plan.drift?.reasons ?? []), refusal.message], entries: plan.drift?.entries ?? [],
      resolution: '可以在「评估」重新准备计划。' },
  };
}
/**
 * The plan of the Book's AI7 初评 Task: the evaluation kind's ledger read in the editor's words, as the baseline plan is. Its
 * steps are what the kind does — read each range for the evidence of each scored item, then score the items — and what it
 * makes is AI7's draft beside the editor's scores, which the record never takes for the editor's. It is started from the bar
 * and gets its shared controls and Run-honoured edits from `withLedgerRunControls`.
 */
export function initialEvaluationPlan(input: {
  projection: InitialEvaluationProjection;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
  profile: { title: string; version: string; items: ReadonlyArray<{ label: string; fullMarks: number }> };
}): TaskPlanProjection {
  const { projection, bookTitle, blocks, profile } = input;
  const intent = projection.taskIntent;
  const checkpoint = projection.checkpoint;
  const manifest = projection.coverageManifest;
  const provider = projection.providerResolutionPlan;
  const plan = projection.executionPlan;
  const envelope = projection.planEnvelope;
  const version = projection.planVersion;
  requirePlan(intent !== null && checkpoint !== null && manifest !== null && provider !== null && plan !== null &&
    envelope !== null && version !== null, 'AI7 初评还没有准备计划。');
  const reading = readRange(blocks, null);
  const units = manifest.units.length;
  const route = provider.executionRoute;
  const remote = provider.remoteBinding;
  const live = isRemoteExecutionRoute(route);
  const ceiling = provider.runBudgetCeiling;
  const revision = projection.planRevision;
  const boundary = envelope.boundary;
  // The baseline's state reading is the ledger's and not the kind's: every state of the one Run record reads the same.
  const state = baselineState(projection as unknown as BaselineAnalysisProjection);
  const needsModelConnection = isRemoteExecutionRoute(route);
  const start: TaskPlanStartProjection = projection.authorization !== null
    ? startedBar(needsModelConnection)
    : !projection.actions.canAuthorize
      ? { readiness: 'changed', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null }
      : { readiness: route.kind === 'none' ? 'no-route' : 'ready', needsModelConnection, planEnvelopeDigest: envelope.digest, categoryDigests: [], reconfirm: null };
  const items = profile.items.map((item) => `${item.label}（满分 ${item.fullMarks}）`).join('、');
  const built: TaskPlanProjection = {
    bookId: projection.bookId,
    kind: 'initial-evaluation',
    ref: intent.taskIntentId,
    wording: { procedure: [profile.title, { technical: ` 第 ${profile.version} 版` }],
      reference: [[profile.title, { technical: `（第 ${profile.version} 版）` }, `：${items}`]] },
    state: revision !== null && projection.authorization === null ? { key: 'changed', label: '计划已变化' } : state,
    planVersion: version.ordinal,
    goal: {
      sentence: INITIAL_EVALUATION_GOAL_SENTENCES[intent.mode],
      chips: { book: bookTitle, position: '全书', selectedGraphemes: reading.graphemes, taskInputRevision: checkpoint.revisionLabel, procedure: `${profile.title} 第 ${profile.version} 版` },
      savedForEdits: checkpoint.createdForDirtyJournal,
    },
    scope: {
      process: `《${bookTitle}》全书 · ${groupedCount(reading.graphemes)} 字 · ${units} 个阅读范围`,
      reference: [`${profile.title}（第 ${profile.version} 版）：${items}`],
      send: live ? `全书各阅读范围的稿件正文（${units} 个），以及汇总时各项依据的说明${procedureInstructionSent(projection.planEnvelope?.procedureContent)}${baselineSynopsisSent(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable)}` : '不发送任何内容',
      notRead: NOT_READ,
    },
    steps: [
      { id: 'units', label: '逐章读取，记下各评分项的依据', result: '每条依据引用它所在的段落', removable: false, removed: false },
      { id: 'reduction', label: '全书综合', result: '各评分项的初评分数与评语，主要优点、主要问题、下一步建议与建议结论，以及市场部分', removable: false, removed: false },
    ],
    participation: { during: boundary !== null && boundary.participation.expected ? boundary.participation.statement : NO_PARTICIPATION, after: '在「评估」中从 AI7 初评开始新的一版，再按你的判断定分' },
    service: {
      role: roleLabel(provider.role),
      provider: providerLabel(live ? route.kind : remote.providerId) + (provider.webToolsBackend === undefined ? '' : ` · 联网检索 · ${webSearchLabel(provider.webToolsBackend)}`),
      decision: researchDecisionLine(live
        ? liveDecision(remote.providerProcessing)
        : route.kind === 'none'
          ? '远程模型服务被拒绝，且没有可执行的本地路由；授权后会在派发前阻止'
          : `远程模型服务被拒绝（${remote.providerProcessing.operationalScope} · ${remote.providerProcessing.version}：0 次实时传输）；由 AI7 本地确定性模型适配器执行`, projection.taskOutcome?.report, provider.webToolsBackend),
      send: live ? `所读范围内的稿件正文发往 ${planModelDestination(route)}` : NOTHING_SENT,
      sendCategory: outboundLabel(provider.outboundDataCategory),
      usage: ceiling !== 'unset' ? `达到 ${groupedCount(ceiling.maxTotalTokens)} tokens 后不再发送新的请求（${units} 个阅读范围）` : live && remote.providerProcessing.operationalScope === 'ordinary-production' ? PRODUCTION_UNSET_USAGE : NO_USAGE,
      usageIsCeiling: ceiling !== 'unset',
      duration: DURATION_UNKNOWN,
      budgetCeiling: budgetCeilingLabel(ceiling),
      accountLimit: ACCOUNT_LIMIT_UNKNOWN,
    },
    outcomes: [
      'AI7 初评：各评分项的初评分数、评语与依据充分度',
      '市场部分：目标读者、差异化卖点、渠道与策略，以及标明「预测 · 低确定性」的市场回报与评奖可能性',
      '这次运行的运行报告',
    ],
    notDo: {
      editorial: [...EDITORIAL_NOT_DO, '不替你打分：评估记录保存的是你的评分', '不选结论：建议结论只标明是 AI7 的', '不评风险项', '不读这本书以外的内容',
        '不联网检索：市场部分只依据这本书的稿件，不对比他社图书，也不预测定价与首印'],
      technical: [...projection.namedNonEffects],
    },
    boundary: {
      adaptable: boundary === null ? [] : boundary.adaptable.map((entry) => ({
        id: entry.adaptationClass,
        label: PLAN_EDIT_ADAPTATION_LABELS[entry.adaptationClass] ?? SAFE_RETRY_ADAPTATION,
        removable: false,
        removed: false,
        movable: false,
        askFirst: false,
      })),
      askFirst: [...LOCKED_BOUNDARY],
    },
    edit: NOT_EDITABLE,
    drift: revision === null ? null : {
      reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'],
      entries: revision.diff.map((entry) => driftEntry(entry, blocks)),
      resolution: '请在「评估」里重新准备 AI7 初评。',
    },
    technical: [
      ...baselineSynopsisTechnical(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable),
      { key: 'task-intent', label: '任务意图', value: intent.taskIntentId },
      { key: 'mode', label: '更新方式', value: `${intent.modeLabel} · ${intent.mode}` },
      { key: 'goal', label: '固定任务目标', value: intent.goal },
      { key: 'expected-outcome', label: '预期结果类别', value: intent.expectedOutcome },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${checkpoint.revisionLabel} · ${checkpoint.revisionId} · ${checkpoint.revisionDigest}` },
      { key: 'coverage-manifest', label: '覆盖清单', value: `${units} 个分析单元 · ${manifest.sectionCount} 个结构段 · ${manifest.totalBlocks} 个段落 · ${manifest.totalGraphemes} 字素 · ${manifest.digest}` },
      { key: 'execution-route', label: '执行路由', value: route.kind === 'none'
        ? `none · ${route.reason}`
        : route.kind !== 'ai7-local-deterministic' ? `${route.kind} · ${route.model} · ${route.endpoint}` : `${route.kind} · ${route.model} · 夹具 ${route.fixtureIdentity} · ${route.fixtureSha256}` },
      { key: 'provider-processing', label: '模型服务数据处理策略', value: pinReading(remote.providerProcessing) },
      { key: 'run-budget-ceiling', label: '任务运行预算上限', value: ceiling === 'unset' ? 'unset' : `${ceiling.maxTotalTokens} tokens` },
      { key: 'execution-steps', label: '计划步骤（记录）', value: plan.steps.join(' → ') },
      { key: 'reducer-stages', label: '归约阶段', value: plan.reducerStages.join(' → ') },
      { key: 'stop-condition', label: '停止条件', value: plan.stopCondition },
      { key: 'prompt-contract', label: '提示契约摘要', value: envelope.promptContractDigest },
      { key: 'dispatch', label: '派发状态', value: envelope.summary },
      { key: 'plan-envelope', label: '计划权限边界', value: envelope.digest },
      ...(projection.authorization === null ? [] : [
        { key: 'authorization', label: '运行授权', value: `${projection.authorization.authorizationId} · ${projection.authorization.origin} · ${projection.authorization.authority} · ${projection.authorization.authorizedAt}` },
      ]),
      ...(projection.run === null ? [] : [
        { key: 'run-record', label: '运行记录', value: `${projection.run.runRecordId} · ${projection.run.state} · ${projection.run.recordedAt}` },
      ]),
    ],
    start,
    defaultRule: noDefaultRule(INITIAL_EVALUATION_NO_RULE),
    runControl: null,
    redo: null,
    resend: null,
    unconfirmed: null,
    reprepare: null,
    clarifications: [],
    budgetStop: null,
  };
  return { ...built, estimate: ledgerPlanEstimate(built, { parts: units, afterParts: 1, sampling: false, webSearch: provider.webToolsBackend !== undefined, ceiling: ceiling !== 'unset' }) };
}

// ---- 审稿意见 (Issue #429, plan slice S81c) ----------------------------------------------------------------------------

/** An analysis Task's state in the drawer's own words, for 评估's 审稿意见 beside the drawer. */
export function readersReportTaskStateLabel(projection: ReadersReportProjection): string {
  return baselineState(projection as unknown as BaselineAnalysisProjection).label;
}

const READERS_REPORT_NO_RULE = '审稿意见还不能设为快速开始默认：每次起草都先看计划，再开始。';

/**
 * The plan of the Book's 审稿意见 Task (EVAL-013): the reader's report kind's ledger read in the editor's words, as 初评's plan
 * is. It names the 定稿 version and the template it drafts from and — in `参考` — the house's 审稿意见 among its 范例, or that
 * there is none (「本社暂无审稿意见范例，本次不参考范例」, the Owner's answer of 2026-10-07). Its steps are what the kind
 * does — read each range for passages the report can point to, then write the five sections — and what it makes is a draft
 * the editor edits on the manuscript surface: never a change of the record, never a delivery. It is started from the bar and
 * gets its shared controls and Run-honoured edits from `withLedgerRunControls`.
 */
export function readersReportPlan(input: {
  projection: ReadersReportProjection;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
  task: { template: ReadersReportTemplate; recordOrdinal: number; profile: { title: string; version: string }; exemplars: string };
}): TaskPlanProjection {
  const { projection, bookTitle, blocks, task } = input;
  const intent = projection.taskIntent;
  const checkpoint = projection.checkpoint;
  const manifest = projection.coverageManifest;
  const provider = projection.providerResolutionPlan;
  const plan = projection.executionPlan;
  const envelope = projection.planEnvelope;
  const version = projection.planVersion;
  requirePlan(intent !== null && checkpoint !== null && manifest !== null && provider !== null && plan !== null &&
    envelope !== null && version !== null, '审稿意见还没有准备计划。');
  const reading = readRange(blocks, null);
  const units = manifest.units.length;
  const route = provider.executionRoute;
  const remote = provider.remoteBinding;
  const live = isRemoteExecutionRoute(route);
  const ceiling = provider.runBudgetCeiling;
  const revision = projection.planRevision;
  const boundary = envelope.boundary;
  const state = baselineState(projection as unknown as BaselineAnalysisProjection);
  const needsModelConnection = isRemoteExecutionRoute(route);
  const start: TaskPlanStartProjection = projection.authorization !== null
    ? startedBar(needsModelConnection)
    : !projection.actions.canAuthorize
      ? { readiness: 'changed', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null }
      : { readiness: route.kind === 'none' ? 'no-route' : 'ready', needsModelConnection, planEnvelopeDigest: envelope.digest, categoryDigests: [], reconfirm: null };
  const templateLabel = READERS_REPORT_TEMPLATE_LABELS[task.template];
  const basis = `第 ${task.recordOrdinal} 版定稿`;
  const built: TaskPlanProjection = {
    bookId: projection.bookId,
    kind: 'readers-report',
    ref: intent.taskIntentId,
    wording: { goal: ['从定稿', { technical: `（第 ${task.recordOrdinal} 版）` }, `的评估起草审稿意见「${templateLabel}」：总体评价、主要优点、主要问题、修改建议与结论`],
      procedure: [task.profile.title, { technical: ` 第 ${task.profile.version} 版` }, ' · 定稿', { technical: `（第 ${task.recordOrdinal} 版）` }],
      reference: [['评估记录定稿', { technical: `（第 ${task.recordOrdinal} 版）` }, `（${task.profile.title}`, { technical: ` 第 ${task.profile.version} 版` }, '）：各项得分与评语、主要优点与问题、风险与结论'], [task.exemplars]] },
    state: revision !== null && projection.authorization === null ? { key: 'changed', label: '计划已变化' } : state,
    planVersion: version.ordinal,
    goal: {
      sentence: `从${basis}的评估起草审稿意见「${templateLabel}」：总体评价、主要优点、主要问题、修改建议与结论`,
      chips: { book: bookTitle, position: '全书', selectedGraphemes: reading.graphemes, taskInputRevision: checkpoint.revisionLabel, procedure: `${task.profile.title} 第 ${task.profile.version} 版 · ${basis}` },
      savedForEdits: checkpoint.createdForDirtyJournal,
    },
    scope: {
      process: `《${bookTitle}》全书 · ${groupedCount(reading.graphemes)} 字 · ${units} 个阅读范围`,
      reference: [
        `评估记录${basis}（${task.profile.title} 第 ${task.profile.version} 版）：各项得分与评语、主要优点与问题、风险与结论`,
        task.exemplars,
      ],
      send: live ? `全书各阅读范围的稿件正文（${units} 个）与定稿的评估记录，以及汇总时各处段落的说明${procedureInstructionSent(projection.planEnvelope?.procedureContent)}${baselineSynopsisSent(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable)}` : '不发送任何内容',
      notRead: NOT_READ,
    },
    steps: [
      { id: 'units', label: '逐章读取，找出可以引用的段落', result: '每处引用都能回到原文位置', removable: false, removed: false },
      { id: 'reduction', label: '按模板写出审稿意见', result: '总体评价、主要优点、主要问题、修改建议、结论', removable: false, removed: false },
    ],
    participation: { during: boundary !== null && boundary.participation.expected ? boundary.participation.statement : NO_PARTICIPATION, after: '在「评估」中打开草稿，在稿件编辑面上修改，保存为版本后可导出为 DOCX' },
    service: {
      role: roleLabel(provider.role),
      provider: providerLabel(live ? route.kind : remote.providerId) + (provider.webToolsBackend === undefined ? '' : ` · 联网检索 · ${webSearchLabel(provider.webToolsBackend)}`),
      decision: researchDecisionLine(live
        ? liveDecision(remote.providerProcessing)
        : route.kind === 'none'
          ? '远程模型服务被拒绝，且没有可执行的本地路由；授权后会在派发前阻止'
          : `远程模型服务被拒绝（${remote.providerProcessing.operationalScope} · ${remote.providerProcessing.version}：0 次实时传输）；由 AI7 本地确定性模型适配器执行`, projection.taskOutcome?.report, provider.webToolsBackend),
      send: live ? `所读范围内的稿件正文与评估记录发往 ${planModelDestination(route)}` : NOTHING_SENT,
      sendCategory: outboundLabel(provider.outboundDataCategory),
      usage: ceiling !== 'unset' ? `达到 ${groupedCount(ceiling.maxTotalTokens)} tokens 后不再发送新的请求（${units} 个阅读范围）` : live && remote.providerProcessing.operationalScope === 'ordinary-production' ? PRODUCTION_UNSET_USAGE : NO_USAGE,
      usageIsCeiling: ceiling !== 'unset',
      duration: DURATION_UNKNOWN,
      budgetCeiling: budgetCeilingLabel(ceiling),
      accountLimit: ACCOUNT_LIMIT_UNKNOWN,
    },
    outcomes: [
      `审稿意见草稿「${templateLabel}」：总体评价、主要优点、主要问题、修改建议与结论`,
      '这次运行的运行报告',
    ],
    notDo: {
      editorial: [
        ...EDITORIAL_NOT_DO,
        '不改评估记录：分数、评语与结论照录你定稿的',
        '不写营销要点：营销要点由交付物中的写作任务生成',
        '不交付、不发送：草稿在稿件编辑面上由你修改',
        '不读这本书以外的内容',
      ],
      technical: [...projection.namedNonEffects],
    },
    boundary: {
      adaptable: boundary === null ? [] : boundary.adaptable.map((entry) => ({
        id: entry.adaptationClass,
        label: PLAN_EDIT_ADAPTATION_LABELS[entry.adaptationClass] ?? SAFE_RETRY_ADAPTATION,
        removable: false,
        removed: false,
        movable: false,
        askFirst: false,
      })),
      askFirst: [...LOCKED_BOUNDARY],
    },
    edit: NOT_EDITABLE,
    drift: revision === null ? null : {
      reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'],
      entries: revision.diff.map((entry) => driftEntry(entry, blocks)),
      resolution: '请在「评估」里重新起草审稿意见。',
    },
    technical: [
      ...baselineSynopsisTechnical(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable),
      { key: 'task-intent', label: '任务意图', value: intent.taskIntentId },
      { key: 'mode', label: '更新方式', value: `${intent.modeLabel} · ${intent.mode}` },
      { key: 'goal', label: '固定任务目标', value: intent.goal },
      { key: 'expected-outcome', label: '预期结果类别', value: intent.expectedOutcome },
      { key: 'template', label: '审稿意见模板', value: `${templateLabel} · ${task.template}` },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${checkpoint.revisionLabel} · ${checkpoint.revisionId} · ${checkpoint.revisionDigest}` },
      { key: 'coverage-manifest', label: '覆盖清单', value: `${units} 个分析单元 · ${manifest.sectionCount} 个结构段 · ${manifest.totalBlocks} 个段落 · ${manifest.totalGraphemes} 字素 · ${manifest.digest}` },
      { key: 'execution-route', label: '执行路由', value: route.kind === 'none'
        ? `none · ${route.reason}`
        : route.kind !== 'ai7-local-deterministic' ? `${route.kind} · ${route.model} · ${route.endpoint}` : `${route.kind} · ${route.model} · 夹具 ${route.fixtureIdentity} · ${route.fixtureSha256}` },
      { key: 'provider-processing', label: '模型服务数据处理策略', value: pinReading(remote.providerProcessing) },
      { key: 'run-budget-ceiling', label: '任务运行预算上限', value: ceiling === 'unset' ? 'unset' : `${ceiling.maxTotalTokens} tokens` },
      { key: 'execution-steps', label: '计划步骤（记录）', value: plan.steps.join(' → ') },
      { key: 'reducer-stages', label: '归约阶段', value: plan.reducerStages.join(' → ') },
      { key: 'stop-condition', label: '停止条件', value: plan.stopCondition },
      { key: 'prompt-contract', label: '提示契约摘要', value: envelope.promptContractDigest },
      { key: 'dispatch', label: '派发状态', value: envelope.summary },
      { key: 'plan-envelope', label: '计划权限边界', value: envelope.digest },
      ...(projection.authorization === null ? [] : [
        { key: 'authorization', label: '运行授权', value: `${projection.authorization.authorizationId} · ${projection.authorization.origin} · ${projection.authorization.authority} · ${projection.authorization.authorizedAt}` },
      ]),
      ...(projection.run === null ? [] : [
        { key: 'run-record', label: '运行记录', value: `${projection.run.runRecordId} · ${projection.run.state} · ${projection.run.recordedAt}` },
      ]),
    ],
    start,
    defaultRule: noDefaultRule(READERS_REPORT_NO_RULE),
    runControl: null,
    redo: null,
    resend: null,
    unconfirmed: null,
    reprepare: null,
    clarifications: [],
    budgetStop: null,
  };
  return { ...built, estimate: ledgerPlanEstimate(built, { parts: units, afterParts: 1, sampling: false, webSearch: provider.webToolsBackend !== undefined, ceiling: ceiling !== 'unset' }) };
}

// ---- 写作任务 (Issue #432, plan slice S84a; V2-UX-DELIV-007) --------------------------------------------------------------

/** A settled writing Task that wrote no draft — its synthesis a gap, a copy of an exemplar refused among them (#688 review). */
export const WRITING_NOT_DRAFTED_LABEL = '已结束 · 未写出草稿' as const;

/**
 * A writing Task's state in the drawer's own words. A settled Task reads 已完成 only when its Run completed: one that wrote no
 * draft says so, and one with gaps says it kept them (#688 review).
 */
function writingState(projection: WritingProjection): TaskPlanProjection['state'] {
  const state = baselineState(projection as unknown as BaselineAnalysisProjection);
  if (projection.state !== 'settled' || projection.taskOutcome === null || projection.taskOutcome.classification === 'completed') return state;
  if (projection.resultSetRevision !== null && (projection.resultSetRevision.writing.draft === null || projection.resultSetRevision.writing.draft.usable === false)) return { ...state, label: WRITING_NOT_DRAFTED_LABEL };
  return { ...state, label: projection.taskOutcome.label };
}

/**
 * The plan's 不会做 line on copying a 范例, in the copy rules the Task's frozen contract carries (#704 P2-2). Under `/2` it names
 * every break a run may be copied across — in the characters, 标点, 空格 or an 外文词; in the words, 标点, 数字 or 编号 — and the
 * word rules as 拉丁字母文字's, whatever the language (#707). The line is in no digest.
 */
export function writingCopyNotDo(rules: WritingCopyRules): string {
  if (rules === 1) return `不照抄范例：与范例有连续 ${WRITING_COPY_SIZES_V1.copyWindow} 个字以上相同的草稿不予采用`;
  const sizes = WRITING_COPY_SIZES;
  return `不照抄范例：与范例有连续 ${sizes.copyWindow} 个字以上相同（跨标点、空格或外文词时 ${sizes.copyWindowAcross} 个字；拉丁字母文字为 ${sizes.copyWords} 个词，跨标点、数字或编号时 ${sizes.copyWordsAcross} 个词）的草稿不予采用`;
}

/**
 * The plan's 不会做 line on copying a 资料库 item a `/3` Task references (Issue #428): the same rules as for a 范例, each item on
 * its own. Only a plan that lists an item says it.
 */
export function writingMaterialCopyNotDo(): string {
  const sizes = WRITING_COPY_SIZES;
  return `不照抄资料库资料：与任何一份资料有连续 ${sizes.copyWindow} 个字以上相同（规则与范例相同，每份资料各自比较）的草稿不予采用`;
}

/** A writing Task whose 范例 is no longer here (#688 re-review): its state, and what its 参考 line adds. */
export const WRITING_EXEMPLAR_GONE_LABEL = '不能开始 · 范例已不在本机' as const;
/** A writing Task one of whose 资料库 items no longer reads at the build its plan pinned (Issue #428). */
export const WRITING_MATERIAL_GONE_LABEL = '不能开始 · 参考资料已不在本机' as const;
export const WRITING_MATERIAL_UNAVAILABLE_LABEL = '不能开始 · 参考资料现在不能列进「允许参考」' as const;
export const WRITING_MATERIAL_CORRUPT_LABEL = '不能开始 · 参考资料的索引记录已损坏' as const;

/**
 * One 资料库 item a writing plan lists under 允许参考 (Issue #428): its pin and the facts the plan names it by, and why it does
 * not read at that build, or `null` when it does.
 */
export interface WritingPlanMaterial {
  readonly source: WritingMaterialSource;
  readonly refusal: { readonly code: string; readonly message: string } | null;
}

/** The first of a writing Task's 资料库 items that keeps a never-started Task from starting, or `null` (Issue #428). */
function writingMaterialGone(projection: WritingProjection, materials: ReadonlyArray<WritingPlanMaterial>): WritingPlanMaterial | null {
  return projection.authorization === null ? materials.find((material) => material.refusal !== null) ?? null : null;
}

/** The plan's line for one 资料库 item under 允许参考 (Issue #428; TASK-032): the product record, its size, the pinned build. */
export function writingMaterialReferenceLine(material: WritingPlanMaterial, started = false): string {
  const line = `资料库资料《${material.source.title}》：已提取 ${groupedCount(material.source.characters)} 字，按计划冻结的索引版本读取（只参照，不照抄）`;
  // A Task already started read the item as its plan pinned: it is not "unable to start", its draft stays readable (Issue #759).
  if (started && material.refusal !== null) {
    return `${line}——${materialSettledReason(material.refusal.code) ?? '这份资料现已不可用'}；已有的草稿仍可查看，再次起草需用「新建文档…」重新准备`;
  }
  return material.refusal === null ? line : `${line}——${material.refusal.code === 'MATERIAL_REFERENCE_UNAVAILABLE'
    ? '这份资料现在不能列进这本书任务的「允许参考」' : material.refusal.code === 'MATERIAL_INDEX_RECORD_INVALID'
      ? '这份资料的索引记录已损坏' : '计划冻结的索引版本已不在本机'}，这次起草不能再开始`;
}

function writingMaterialRefusalLabel(material: WritingPlanMaterial): string {
  return material.refusal?.code === 'MATERIAL_REFERENCE_UNAVAILABLE' ? WRITING_MATERIAL_UNAVAILABLE_LABEL
    : material.refusal?.code === 'MATERIAL_INDEX_RECORD_INVALID' ? WRITING_MATERIAL_CORRUPT_LABEL : WRITING_MATERIAL_GONE_LABEL;
}

/** Whether a writing Task can never start because its 范例 is no longer here: not yet started, its exemplars' text gone. */
function writingExemplarGone(projection: WritingProjection, exemplarsHere: boolean): boolean {
  return !exemplarsHere && projection.authorization === null;
}

/**
 * A writing Task's state in the drawer's own words, for 交付物's 新建文档 · 写作任务 beside the drawer — a Task whose 范例 is
 * no longer here says so on both (Issue #698).
 */
export function writingTaskStateLabel(projection: WritingProjection, exemplarsHere: boolean, materials: ReadonlyArray<WritingPlanMaterial> = []): string {
  if (writingExemplarGone(projection, exemplarsHere)) return WRITING_EXEMPLAR_GONE_LABEL;
  const material = writingMaterialGone(projection, materials);
  return material !== null ? writingMaterialRefusalLabel(material) : writingState(projection).label;
}
export const WRITING_EXEMPLAR_GONE_SUFFIX = '——这些范例已不在本机，这次起草不能再开始' as const;

/** A writing plan read without the store's rule facts (S84b): the store always gives them, so only a plan read alone says this. */
export const WRITING_NO_RULE = '这份写作计划现在不能设为快速开始默认；请从「交付物」重新打开计划。';

/**
 * What a writing Task references, in the plan's words (DELIV-007): each part of its frozen reference set as it is there, or
 * that the Book has none — read from the contract input, never from anything the Task did not freeze.
 */
export function writingReferenceLines(input: WritingContractInput, exemplarsHere = true, materials: ReadonlyArray<WritingPlanMaterial> = [], started = false): string[] {
  const named = (list: ReadonlyArray<string>, none: string): string => (list.length === 0 ? none : list.join('、'));
  const synopsis = input.synopsis;
  const evaluation = input.evaluation;
  return [
    synopsis === null
      ? '本书尚无基线分析，本次不参考梗概与人物'
      : `基线分析的梗概${synopsis.excerpt ? '（节选开头）' : ''}与 ${synopsis.characters.length} 位人物${synopsis.characters.length === 0 ? '' : `：${synopsis.characters.map((entry) => entry.name).join('、')}`}`,
    evaluation === null
      ? '本书尚无定稿的评估，本次不参考评估结论与营销要点'
      : `定稿评估的结论「${evaluation.conclusion}」与主要优点 ${evaluation.strengths.length} 条${evaluation.market === null
        ? '（这一版没有 AI7 初评的市场部分）'
        : `，营销要点：目标读者 ${evaluation.market.readers.length} 条、差异化卖点 ${evaluation.market.sellingPoints.length} 条、渠道与策略 ${evaluation.market.channels.length} 条`}`,
    // A 范例 the Task referenced and this data no longer holds is said so where it is named (#688 re-review).
    exemplarsHere ? writingExemplarLine(input.type.label, input.exemplars) : `${writingExemplarLine(input.type.label, input.exemplars)}${WRITING_EXEMPLAR_GONE_SUFFIX}`,
    // The 资料库 items the editor listed under 允许参考, one line each, after the 范例 (Issue #428); a plan that lists none has none.
    ...materials.map((material) => writingMaterialReferenceLine(material, started)),
    `图书信息：《${input.book.title}》 · 作者：${named(input.book.authors, '未填写')} · 责编：${named(input.book.editors, '未填写')} · 书系：${named(input.book.series, '不在任何书系中')}`,
    `你写的受众「${input.audience}」、渠道「${input.channel}」${input.requirements === null ? '' : `与其他要求「${input.requirements}」`}`,
  ];
}

/**
 * The plan of the Book's writing Task (DELIV-007): the writing kind's ledger read in the editor's words, as 审稿意见's plan is.
 * It names the house type, the editor's words and — in `参考` — each part of the reference set or that the Book has none, the
 * house's 范例 of the type among them, referenced and never copied. Its steps are what the kind does — read each range for what
 * the document can draw on, then write it — and what it makes is a draft that becomes the type's document in its 起草 phase
 * once the editor opens it: never a delivery. It is started from the bar — or by 快速开始 under the Book's writing 默认执行规则,
 * which `设为快速开始默认…` sets from it (S84b; `defaultRule`) — with shared controls and Run-honoured edits added by `withLedgerRunControls`.
 */
export function writingPlan(input: {
  projection: WritingProjection;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
  input: WritingContractInput;
  /** Whether every 范例 the Task referenced still gives the text it pinned; when not, the plan can never be started. */
  exemplarsHere?: boolean;
  /** `设为快速开始默认…` for this plan, and the rule its Task was started under (S84b), as the store reads them. */
  defaultRule?: TaskPlanDefaultRuleProjection;
  /** The copy rules the Task's frozen contract carries (#704 P2-2): the 不会做 line names those, not today's. */
  copyRules?: WritingCopyRules;
  /** The 资料库 items the Task's plan lists under 允许参考 (Issue #428), as its row pins them: none for a `/1` or `/2` Task. */
  materials?: ReadonlyArray<WritingPlanMaterial>;
}): TaskPlanProjection {
  const { projection, bookTitle, blocks } = input;
  const task = input.input;
  const exemplarsHere = input.exemplarsHere ?? true;
  const materials = input.materials ?? [];
  const intent = projection.taskIntent;
  const checkpoint = projection.checkpoint;
  const manifest = projection.coverageManifest;
  const provider = projection.providerResolutionPlan;
  const plan = projection.executionPlan;
  const envelope = projection.planEnvelope;
  const version = projection.planVersion;
  requirePlan(intent !== null && checkpoint !== null && manifest !== null && provider !== null && plan !== null &&
    envelope !== null && version !== null, '写作任务还没有准备计划。');
  const reading = readRange(blocks, null);
  const units = manifest.units.length;
  const route = provider.executionRoute;
  const remote = provider.remoteBinding;
  const live = isRemoteExecutionRoute(route);
  const ceiling = provider.runBudgetCeiling;
  const revision = projection.planRevision;
  const boundary = envelope.boundary;
  // A Task whose 范例 is no longer here, or one of whose 资料库 items no longer reads at the build its plan pinned (Issue #428), is
  // never started.
  const materialGone = writingExemplarGone(projection, exemplarsHere) ? null : writingMaterialGone(projection, materials);
  const gone = writingExemplarGone(projection, exemplarsHere) || materialGone !== null;
  const state = gone ? { key: 'ready' as const, label: materialGone === null ? WRITING_EXEMPLAR_GONE_LABEL : writingMaterialRefusalLabel(materialGone) } : writingState(projection);
  const needsModelConnection = isRemoteExecutionRoute(route);
  // A Task whose 范例 is no longer here is never started (#688 re-review): the bar says why, and offers nothing that starts it.
  const start: TaskPlanStartProjection = gone
    ? { readiness: 'unavailable', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null, unavailableReason: materialGone?.refusal?.message ?? WRITING_EXEMPLAR_MOVED }
    : projection.authorization !== null
    ? startedBar(needsModelConnection)
    : !projection.actions.canAuthorize
      ? { readiness: 'changed', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null }
      : { readiness: route.kind === 'none' ? 'no-route' : 'ready', needsModelConnection, planEnvelopeDigest: envelope.digest, categoryDigests: [], reconfirm: null };
  const typeLabel = task.type.label;
  const built: TaskPlanProjection = {
    bookId: projection.bookId,
    kind: 'writing',
    ref: intent.taskIntentId,
    state: !gone && revision !== null && projection.authorization === null ? { key: 'changed', label: '计划已变化' } : state,
    planVersion: version.ordinal,
    goal: {
      sentence: `为《${bookTitle}》起草「${typeLabel}」：受众「${task.audience}」，渠道「${task.channel}」`,
      chips: { book: bookTitle, position: '全书', selectedGraphemes: reading.graphemes, taskInputRevision: checkpoint.revisionLabel, procedure: `写作任务 · ${typeLabel}` },
      savedForEdits: checkpoint.createdForDirtyJournal,
    },
    scope: {
      process: `《${bookTitle}》全书 · ${groupedCount(reading.graphemes)} 字 · ${units} 个阅读范围`,
      reference: writingReferenceLines(task, exemplarsHere, materials, projection.authorization !== null),
      send: live
        ? `全书各阅读范围的稿件正文（${units} 个）、上面列出的参考材料——其中包括其他图书的范例原文${materials.length === 0 ? '' : '与资料库资料原文'}——与你写的受众、渠道和要求，以及汇总时各处段落的说明${procedureInstructionSent(projection.planEnvelope?.procedureContent)}${baselineSynopsisSent(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable)}`
        : '不发送任何内容',
      notRead: NOT_READ,
    },
    steps: [
      { id: 'units', label: '逐章读取，找出文档可以取用的看点、人物与主题', result: '每处引用都能回到原文位置', removable: false, removed: false },
      { id: 'reduction', label: `依据参考材料写出「${typeLabel}」`, result: '文档的标题与各部分；范例只参照，不复制', removable: false, removed: false },
    ],
    participation: {
      during: boundary !== null && boundary.participation.expected ? boundary.participation.statement : NO_PARTICIPATION,
      after: `在「交付物」的新建文档 · 写作任务中打开草稿：它成为这本书的「${typeLabel}」，处于「起草」阶段，在稿件编辑面上修改`,
    },
    service: {
      role: roleLabel(provider.role),
      provider: providerLabel(live ? route.kind : remote.providerId) + (provider.webToolsBackend === undefined ? '' : ` · 联网检索 · ${webSearchLabel(provider.webToolsBackend)}`),
      decision: researchDecisionLine(live
        ? liveDecision(remote.providerProcessing)
        : route.kind === 'none'
          ? '远程模型服务被拒绝，且没有可执行的本地路由；授权后会在派发前阻止'
          : `远程模型服务被拒绝（${remote.providerProcessing.operationalScope} · ${remote.providerProcessing.version}：0 次实时传输）；由 AI7 本地确定性模型适配器执行`, projection.taskOutcome?.report, provider.webToolsBackend),
      send: live ? `所读范围内的稿件正文与参考材料发往 ${planModelDestination(route)}` : NOTHING_SENT,
      sendCategory: outboundLabel(provider.outboundDataCategory),
      usage: ceiling !== 'unset' ? `达到 ${groupedCount(ceiling.maxTotalTokens)} tokens 后不再发送新的请求（${units} 个阅读范围）` : live && remote.providerProcessing.operationalScope === 'ordinary-production' ? PRODUCTION_UNSET_USAGE : NO_USAGE,
      usageIsCeiling: ceiling !== 'unset',
      duration: DURATION_UNKNOWN,
      budgetCeiling: budgetCeilingLabel(ceiling),
      accountLimit: ACCOUNT_LIMIT_UNKNOWN,
    },
    outcomes: [
      `「${typeLabel}」草稿：标题与各部分，打开后处于「起草」阶段`,
      '这次运行的运行报告',
    ],
    notDo: {
      editorial: [
        ...EDITORIAL_NOT_DO,
        writingCopyNotDo(input.copyRules ?? 2),
        ...(materials.length === 0 ? [] : [writingMaterialCopyNotDo()]),
        '不交付、不发送：草稿在稿件编辑面上由你修改',
        '不改评估记录与基线分析',
        '不读这本书以外的稿件',
      ],
      technical: [...projection.namedNonEffects],
    },
    boundary: {
      adaptable: boundary === null ? [] : boundary.adaptable.map((entry) => ({
        id: entry.adaptationClass,
        label: PLAN_EDIT_ADAPTATION_LABELS[entry.adaptationClass] ?? SAFE_RETRY_ADAPTATION,
        removable: false,
        removed: false,
        movable: false,
        askFirst: false,
      })),
      askFirst: [...LOCKED_BOUNDARY],
    },
    edit: NOT_EDITABLE,
    drift: revision === null ? null : {
      reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'],
      entries: revision.diff.map((entry) => driftEntry(entry, blocks)),
      resolution: '请在「交付物」的新建文档 · 写作任务里重新起草。',
    },
    technical: [
      ...baselineSynopsisTechnical(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable),
      { key: 'task-intent', label: '任务意图', value: intent.taskIntentId },
      { key: 'mode', label: '更新方式', value: `${intent.modeLabel} · ${intent.mode}` },
      { key: 'goal', label: '固定任务目标', value: intent.goal },
      { key: 'expected-outcome', label: '预期结果类别', value: intent.expectedOutcome },
      { key: 'document-type', label: '文档类型', value: `${typeLabel} · ${task.type.typeId}` },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${checkpoint.revisionLabel} · ${checkpoint.revisionId} · ${checkpoint.revisionDigest}` },
      { key: 'coverage-manifest', label: '覆盖清单', value: `${units} 个分析单元 · ${manifest.sectionCount} 个结构段 · ${manifest.totalBlocks} 个段落 · ${manifest.totalGraphemes} 字素 · ${manifest.digest}` },
      { key: 'execution-route', label: '执行路由', value: route.kind === 'none'
        ? `none · ${route.reason}`
        : route.kind !== 'ai7-local-deterministic' ? `${route.kind} · ${route.model} · ${route.endpoint}` : `${route.kind} · ${route.model} · 夹具 ${route.fixtureIdentity} · ${route.fixtureSha256}` },
      { key: 'provider-processing', label: '模型服务数据处理策略', value: pinReading(remote.providerProcessing) },
      { key: 'run-budget-ceiling', label: '任务运行预算上限', value: ceiling === 'unset' ? 'unset' : `${ceiling.maxTotalTokens} tokens` },
      { key: 'execution-steps', label: '计划步骤（记录）', value: plan.steps.join(' → ') },
      { key: 'reducer-stages', label: '归约阶段', value: plan.reducerStages.join(' → ') },
      { key: 'stop-condition', label: '停止条件', value: plan.stopCondition },
      { key: 'prompt-contract', label: '提示契约摘要', value: envelope.promptContractDigest },
      // 允许参考's 资料库 items as product records and exact versions (Issue #428; TASK-032, TASK-036).
      ...(materials.length === 0 ? [] : [{
        key: 'material-references',
        label: '允许参考的资料库资料',
        value: materials.map(({ source }) => `《${source.title}》 · ${source.materialId} · 索引版本 ${source.indexDigest}`).join('；'),
      }]),
      { key: 'dispatch', label: '派发状态', value: envelope.summary },
      { key: 'plan-envelope', label: '计划权限边界', value: envelope.digest },
      ...(projection.authorization === null ? [] : [
        { key: 'authorization', label: '运行授权', value: `${projection.authorization.authorizationId} · ${projection.authorization.origin} · ${projection.authorization.authority} · ${projection.authorization.authorizedAt}` },
      ]),
      ...(projection.run === null ? [] : [
        { key: 'run-record', label: '运行记录', value: `${projection.run.runRecordId} · ${projection.run.state} · ${projection.run.recordedAt}` },
      ]),
    ],
    start,
    defaultRule: input.defaultRule ?? noDefaultRule(WRITING_NO_RULE),
    runControl: null,
    redo: null,
    resend: null,
    unconfirmed: null,
    reprepare: null,
    clarifications: [],
    budgetStop: null,
  };
  return { ...built, estimate: ledgerPlanEstimate(built, { parts: units, afterParts: 1, sampling: false, webSearch: provider.webToolsBackend !== undefined, ceiling: ceiling !== 'unset' }) };
}

// ---- 按我的评分重写评语 (Issue #429, plan slice S81b2) ------------------------------------------------------------------

/** An analysis Task's state in the drawer's own words, for 评估's rewrite beside the drawer. */
export function evaluationRewriteTaskStateLabel(projection: EvaluationRewriteProjection): string {
  return baselineState(projection as unknown as BaselineAnalysisProjection).label;
}

const EVALUATION_REWRITE_NO_RULE = '按我的评分重写评语还不能设为快速开始默认：每次重写都先看计划，再开始。';

/**
 * The plan of the Book's rewrite Task (EVAL-008): the evaluation rewrite kind's ledger read in the editor's words, as 审稿意见's
 * plan is. It names the version and the saved entry whose scores the 评语 are rewritten to, and the items the editor scored; its
 * steps are what the kind does — read each range for what bears out the editor's scores, then rewrite each 评语 and the 总评 —
 * and what it makes is a proposal: never a number, never a change of the record until the editor 采用 it. It is started from
 * the bar, with shared controls and Run-honoured edits added by `withLedgerRunControls`.
 */
export function evaluationRewritePlan(input: {
  projection: EvaluationRewriteProjection;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
  task: { recordOrdinal: number; entryOrdinal: number; profile: { title: string; version: string }; scored: ReadonlyArray<{ label: string; score: number; fullMarks: number }> };
}): TaskPlanProjection {
  const { projection, bookTitle, blocks, task } = input;
  const intent = projection.taskIntent;
  const checkpoint = projection.checkpoint;
  const manifest = projection.coverageManifest;
  const provider = projection.providerResolutionPlan;
  const plan = projection.executionPlan;
  const envelope = projection.planEnvelope;
  const version = projection.planVersion;
  requirePlan(intent !== null && checkpoint !== null && manifest !== null && provider !== null && plan !== null &&
    envelope !== null && version !== null, '按我的评分重写评语还没有准备计划。');
  const reading = readRange(blocks, null);
  const units = manifest.units.length;
  const route = provider.executionRoute;
  const remote = provider.remoteBinding;
  const live = isRemoteExecutionRoute(route);
  const ceiling = provider.runBudgetCeiling;
  const revision = projection.planRevision;
  const boundary = envelope.boundary;
  const state = baselineState(projection as unknown as BaselineAnalysisProjection);
  const needsModelConnection = isRemoteExecutionRoute(route);
  const start: TaskPlanStartProjection = projection.authorization !== null
    ? startedBar(needsModelConnection)
    : !projection.actions.canAuthorize
      ? { readiness: 'changed', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null }
      : { readiness: route.kind === 'none' ? 'no-route' : 'ready', needsModelConnection, planEnvelopeDigest: envelope.digest, categoryDigests: [], reconfirm: null };
  const basis = `第 ${task.recordOrdinal} 版评估（第 ${task.entryOrdinal} 次保存）`;
  const scored = task.scored.map((item) => `${item.label} ${Number.isInteger(item.score) ? item.score : item.score.toFixed(1)} / ${item.fullMarks}`).join('、');
  const built: TaskPlanProjection = {
    bookId: projection.bookId,
    kind: 'evaluation-rewrite',
    ref: intent.taskIntentId,
    wording: { goal: ['按你在评估', { technical: `（第 ${task.recordOrdinal} 版，第 ${task.entryOrdinal} 次保存）` }, '中的修改重新生成评估报告（各项评语、总评、优点与问题），分数与结论不变；生成后由你决定采用还是放弃'],
      procedure: [task.profile.title, { technical: ` 第 ${task.profile.version} 版` }, ' · 评估', { technical: `（第 ${task.recordOrdinal} 版，第 ${task.entryOrdinal} 次保存）` }],
      reference: [['评估', { technical: `（第 ${task.recordOrdinal} 版，第 ${task.entryOrdinal} 次保存）` }, `：你的评分（${scored}）、调分原因、现在的评语、优点、问题、总评、风险与结论，以及 AI7 原报告`]] },
    state: revision !== null && projection.authorization === null ? { key: 'changed', label: '计划已变化' } : state,
    planVersion: version.ordinal,
    goal: {
      sentence: `按你在${basis}中的修改重新生成评估报告（各项评语、总评、优点与问题），分数与结论不变；生成后由你决定采用还是放弃`,
      chips: { book: bookTitle, position: '全书', selectedGraphemes: reading.graphemes, taskInputRevision: checkpoint.revisionLabel, procedure: `${task.profile.title} 第 ${task.profile.version} 版 · ${basis}` },
      savedForEdits: checkpoint.createdForDirtyJournal,
    },
    scope: {
      process: `《${bookTitle}》全书 · ${groupedCount(reading.graphemes)} 字 · ${units} 个阅读范围`,
      reference: [`${basis}：你的评分（${scored}）、调分原因、现在的评语、优点、问题、总评、风险与结论，以及 AI7 原报告`],
      send: live ? `全书各阅读范围的稿件正文（${units} 个）与这一版评估的评分和评语，以及汇总时各项依据的说明${procedureInstructionSent(projection.planEnvelope?.procedureContent)}${baselineSynopsisSent(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable)}` : '不发送任何内容',
      notRead: NOT_READ,
    },
    steps: [
      { id: 'units', label: '逐章读取，记下能说明你所给分数与修改的依据', result: '每条依据引用它所在的段落', removable: false, removed: false },
      { id: 'reduction', label: '按你的修改重新生成评估报告', result: '各项评语、总评、优点与问题，与你的分数和修改一致', removable: false, removed: false },
    ],
    participation: { during: boundary !== null && boundary.participation.expected ? boundary.participation.statement : NO_PARTICIPATION, after: '在「评估」中对照新旧报告，决定采用还是放弃' },
    service: {
      role: roleLabel(provider.role),
      provider: providerLabel(live ? route.kind : remote.providerId) + (provider.webToolsBackend === undefined ? '' : ` · 联网检索 · ${webSearchLabel(provider.webToolsBackend)}`),
      decision: researchDecisionLine(live
        ? liveDecision(remote.providerProcessing)
        : route.kind === 'none'
          ? '远程模型服务被拒绝，且没有可执行的本地路由；授权后会在派发前阻止'
          : `远程模型服务被拒绝（${remote.providerProcessing.operationalScope} · ${remote.providerProcessing.version}：0 次实时传输）；由 AI7 本地确定性模型适配器执行`, projection.taskOutcome?.report, provider.webToolsBackend),
      send: live ? `所读范围内的稿件正文与这一版评估的评分和评语发往 ${planModelDestination(route)}` : NOTHING_SENT,
      sendCategory: outboundLabel(provider.outboundDataCategory),
      usage: ceiling !== 'unset' ? `达到 ${groupedCount(ceiling.maxTotalTokens)} tokens 后不再发送新的请求（${units} 个阅读范围）` : live && remote.providerProcessing.operationalScope === 'ordinary-production' ? PRODUCTION_UNSET_USAGE : NO_USAGE,
      usageIsCeiling: ceiling !== 'unset',
      duration: DURATION_UNKNOWN,
      budgetCeiling: budgetCeilingLabel(ceiling),
      accountLimit: ACCOUNT_LIMIT_UNKNOWN,
    },
    outcomes: [
      '新版评估报告的各项评语、总评、优点与问题，放在现在的报告旁边，等你采用或放弃',
      '这次运行的运行报告',
    ],
    notDo: {
      editorial: [
        ...EDITORIAL_NOT_DO,
        '不改分数：每一项的分数照你保存的',
        '不自动写入评估：新版报告要你采用后才记入这一版',
        '不改你选定的结论，不改风险项',
        '不读这本书以外的内容',
      ],
      technical: [...projection.namedNonEffects],
    },
    boundary: {
      adaptable: boundary === null ? [] : boundary.adaptable.map((entry) => ({
        id: entry.adaptationClass,
        label: PLAN_EDIT_ADAPTATION_LABELS[entry.adaptationClass] ?? SAFE_RETRY_ADAPTATION,
        removable: false,
        removed: false,
        movable: false,
        askFirst: false,
      })),
      askFirst: [...LOCKED_BOUNDARY],
    },
    edit: NOT_EDITABLE,
    drift: revision === null ? null : {
      reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'],
      entries: revision.diff.map((entry) => driftEntry(entry, blocks)),
      resolution: '请在「评估」里再次按你的评分重写评语。',
    },
    technical: [
      ...baselineSynopsisTechnical(projection.executionPlan?.baselineSynopsisContext, projection.executionPlan?.baselineSynopsisUnavailable),
      { key: 'task-intent', label: '任务意图', value: intent.taskIntentId },
      { key: 'mode', label: '更新方式', value: `${intent.modeLabel} · ${intent.mode}` },
      { key: 'goal', label: '固定任务目标', value: intent.goal },
      { key: 'expected-outcome', label: '预期结果类别', value: intent.expectedOutcome },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${checkpoint.revisionLabel} · ${checkpoint.revisionId} · ${checkpoint.revisionDigest}` },
      { key: 'coverage-manifest', label: '覆盖清单', value: `${units} 个分析单元 · ${manifest.sectionCount} 个结构段 · ${manifest.totalBlocks} 个段落 · ${manifest.totalGraphemes} 字素 · ${manifest.digest}` },
      { key: 'execution-route', label: '执行路由', value: route.kind === 'none'
        ? `none · ${route.reason}`
        : route.kind !== 'ai7-local-deterministic' ? `${route.kind} · ${route.model} · ${route.endpoint}` : `${route.kind} · ${route.model} · 夹具 ${route.fixtureIdentity} · ${route.fixtureSha256}` },
      { key: 'provider-processing', label: '模型服务数据处理策略', value: pinReading(remote.providerProcessing) },
      { key: 'run-budget-ceiling', label: '任务运行预算上限', value: ceiling === 'unset' ? 'unset' : `${ceiling.maxTotalTokens} tokens` },
      { key: 'execution-steps', label: '计划步骤（记录）', value: plan.steps.join(' → ') },
      { key: 'reducer-stages', label: '归约阶段', value: plan.reducerStages.join(' → ') },
      { key: 'stop-condition', label: '停止条件', value: plan.stopCondition },
      { key: 'prompt-contract', label: '提示契约摘要', value: envelope.promptContractDigest },
      { key: 'dispatch', label: '派发状态', value: envelope.summary },
      { key: 'plan-envelope', label: '计划权限边界', value: envelope.digest },
      ...(projection.authorization === null ? [] : [
        { key: 'authorization', label: '运行授权', value: `${projection.authorization.authorizationId} · ${projection.authorization.origin} · ${projection.authorization.authority} · ${projection.authorization.authorizedAt}` },
      ]),
      ...(projection.run === null ? [] : [
        { key: 'run-record', label: '运行记录', value: `${projection.run.runRecordId} · ${projection.run.state} · ${projection.run.recordedAt}` },
      ]),
    ],
    start,
    defaultRule: noDefaultRule(EVALUATION_REWRITE_NO_RULE),
    runControl: null,
    redo: null,
    resend: null,
    unconfirmed: null,
    reprepare: null,
    clarifications: [],
    budgetStop: null,
  };
  return { ...built, estimate: ledgerPlanEstimate(built, { parts: units, afterParts: 1, sampling: false, webSearch: provider.webToolsBackend !== undefined, ceiling: ceiling !== 'unset' }) };
}

/** What the Run read before the Run Budget Ceiling stopped it (Issue #51, S16a; MODEL-016); `null` for any other Run. */
function baselineBudgetStop(projection: BaselineAnalysisProjection): TaskPlanProjection['budgetStop'] {
  const stop = projection.run?.state === 'interrupted' ? projection.taskOutcome?.stop ?? null : null;
  if (stop === null) return null;
  // Under developer-live the launch sets the ceiling (ADR 0070): the plan cannot raise it.
  const launchSetsCeiling = projection.planEnvelope?.providerStatus === 'remote-eligible-developer-live';
  return { maxTotalTokens: stop.maxTotalTokens, usedTokens: stop.usedTokens, unitsSettled: stop.unitsSettled, unitsTotal: stop.unitsTotal, launchSetsCeiling };
}

// ---- Clarification Requests (Issue #422, plan slice S76d) --------------------------------------------------------

/**
 * The card's own words (V2-UX-CLAR-002, INPUT-002, INPUT-003; editor-surfaces §6 澄清卡): the question and why it is
 * asked, what waits and what goes on, what happens after an answer, and the two choices — neither chosen, 再试一次 marked
 * 推荐 with its reason — each with its consequence.
 */
export const CLARIFICATION_WHY = '你把「模型服务暂时出错时，同一个阅读范围安全地再试一次」改成了「先问你」，所以 AI7 先停下这一步来问你。';
export const CLARIFICATION_SCOPE_CONTINUING = '该步骤等待说明 · 其他步骤仍在继续';
export const CLARIFICATION_SCOPE_WAITING = '任务等待你的说明';
export const CLARIFICATION_SCOPE_PAUSED = '任务已暂停：回答会先记下，续行后按它接着做';
export const CLARIFICATION_SCOPE_RESUMABLE = '任务已中断：回答会先记下，续行后按它接着做';
export const CLARIFICATION_AFTER = '回答后：选「再试一次」，AI7 把这个阅读范围再发送一次；选「不重试，记为缺口」，它记为缺口。之后接着做归纳和抽样。';
export const CLARIFICATION_OPTIONS = [
  {
    id: 'retry' as const,
    label: '再试一次',
    consequence: '再发送一次这个阅读范围；已读完的部分不重复。',
    recommended: '推荐：这类错误通常是暂时的，再试一次就能安全地补上这个阅读范围',
  },
  {
    id: 'record-gap' as const,
    label: '不重试，记为缺口',
    consequence: '这个阅读范围记为缺口，缺口写进结果；其余照常。',
    recommended: null,
  },
];
export const CLARIFICATION_NOTE = { label: '自行说明…', hint: '补充你的考虑，和所选的回答一起记下；不改变所选回答的意思。', maxLength: 500 } as const;
export const CLARIFICATION_UNANSWERABLE_ENDED = '这次运行已经结束，这个问题不再等你回答';
export const CLARIFICATION_UNANSWERABLE_CANCELLING = '任务正在取消，这个问题不再等你回答';

/** The question a unit's safe retry asks (CLAR-002): which range, and what the editor decides. */
export function clarificationQuestion(unitOrdinal: number): string {
  return `第 ${unitOrdinal} 个阅读范围：模型服务暂时出错，这一次没有读成。要安全地再试一次吗？`;
}

/** An answer as the card keeps it once given (CLAR-005): the choice, and the note that qualifies it. */
export function clarificationAnsweredLine(label: string, note: string | null): string {
  return `你已回答：${label}${note === null ? '' : ` · 说明：${note}`}`;
}

/** What the Run asked the editor, as the drawer's cards show it, open questions first. */
export function baselineClarifications(
  projection: Pick<BaselineAnalysisProjection, 'run'>,
  facts: ReadonlyArray<ClarificationFacts>,
  stopped?: BaselineStoppedRunFacts,
): TaskPlanClarificationProjection[] {
  const run = projection.run;
  if (run === null) return [];
  // A Run waiting for its answer goes on once answered (CLAR-006), so it is answered only while it could go on as it was
  // authorized — the plan, its kept progress, the launch's binding — as 续行 is revalidated (CONT-015, CONT-016).
  const blocked = run.state === 'awaiting-clarification' && stopped !== undefined && stopped.blockers.length > 0 ? stopped.blockers.join('') : null;
  const answerableStates = new Set(['admitted', 'executing', 'pausing', 'paused', 'resumable', 'awaiting-clarification']);
  const scope = run.state === 'awaiting-clarification' ? CLARIFICATION_SCOPE_WAITING
    : run.state === 'paused' || run.state === 'pausing' ? CLARIFICATION_SCOPE_PAUSED
      : run.state === 'resumable' ? CLARIFICATION_SCOPE_RESUMABLE
        : CLARIFICATION_SCOPE_CONTINUING;
  const cards = facts.filter((entry) => entry.runRecordId === run.runRecordId).map((entry): TaskPlanClarificationProjection => {
    const answered = entry.answer;
    if (entry.origin === 'model' && entry.modelQuestion !== undefined) {
      const model = entry.modelQuestion;
      const options: TaskPlanClarificationProjection['options'] = [
        ...(model.options ?? []).map((label, index) => ({ id: `model-option-${index}` as `model-option-${0 | 1 | 2 | 3}`, label,
          consequence: '把这个回答发送给模型，接着处理这个阅读范围。', recommended: null })),
        { id: 'no-answer', label: '不回答', consequence: '告诉模型你不回答，按已有信息接着做。', recommended: null },
      ];
      const open = answered === null && answerableStates.has(run.state);
      const label = answered?.optionId === 'free-text' ? '自行说明' : options.find((option) => option.id === answered?.optionId)?.label ?? '不回答';
      return {
        origin: 'model', freeTextAllowed: model.freeTextAllowed, taskIntentId: entry.taskIntentId,
        requestId: entry.requestId, unitOrdinal: entry.unitOrdinal, planVersion: entry.planVersion, raisedAt: entry.raisedAt,
        question: model.question, why: '模型需要你的决定来处理这个阅读范围。',
        detail: '每个阅读范围最多提问一次；24 小时未回答将按「不回答」接着做。', scope,
        after: '回答后：把你的回答发送给模型一次，接着处理这个阅读范围；已完成的部分保留。', options,
        note: { label: '自行说明…', hint: '直接回答这个问题，最多 500 字素。', maxLength: 500 },
        state: answered !== null ? 'answered' : open ? 'open' : 'unanswered',
        answer: answered === null ? null : { optionId: answered.optionId, label, note: answered.note, answeredAt: answered.answeredAt,
          line: answered.timedOut === true ? '24 小时未回答，已按「不回答」接着做。' : clarificationAnsweredLine(label, answered.note) },
        answerable: { reason: open ? blocked : answered !== null ? '这个问题已经回答过了' : CLARIFICATION_UNANSWERABLE_ENDED },
      };
    }
    const option = answered === null ? null : CLARIFICATION_OPTIONS.find((candidate) => candidate.id === answered.optionId)!;
    const open = answered === null && answerableStates.has(run.state);
    return {
      requestId: entry.requestId,
      unitOrdinal: entry.unitOrdinal,
      planVersion: entry.planVersion,
      raisedAt: entry.raisedAt,
      question: clarificationQuestion(entry.unitOrdinal),
      why: CLARIFICATION_WHY,
      detail: `模型服务那边的情况：${entry.failure.reason}`,
      scope,
      after: CLARIFICATION_AFTER,
      options: CLARIFICATION_OPTIONS,
      note: CLARIFICATION_NOTE,
      state: answered !== null ? 'answered' : open ? 'open' : 'unanswered',
      answer: answered === null || option === null ? null : {
        optionId: answered.optionId,
        label: option.label,
        note: answered.note,
        answeredAt: answered.answeredAt,
        line: clarificationAnsweredLine(option.label, answered.note),
      },
      answerable: {
        reason: open ? blocked
          : answered !== null ? '这个问题已经回答过了'
            : run.state === 'cancelling' ? CLARIFICATION_UNANSWERABLE_CANCELLING : CLARIFICATION_UNANSWERABLE_ENDED,
      },
    };
  });
  return [...cards.filter((card) => card.state === 'open'), ...cards.filter((card) => card.state !== 'open')];
}

// ---- 取消任务 and the activity card (Issue #422, plan slice S76a) -----------------------------------------------

/** 暂停 is offered while a Run executes or waits its turn in the slot (CTRL-001, CTRL-008); otherwise it says why not. */
export const RUN_CONTROL_PAUSE_REASON = '这项任务现在没有在运行，不能暂停；可以取消它';
/**
 * 改计划重做 is offered once the Run has stopped (editor-surfaces §6: 暂停后出现 续行 与 改计划重做; Issue #422, S76c); a
 * Run still under way says to pause it first.
 */
export const RUN_CONTROL_REDO_REASON = '先暂停，再重新开始';
/** A stopped Run that never began reading has nothing to redo from: it is cancelled, and the Task prepared again. */
export const RUN_CONTROL_REDO_NOT_BEGUN_REASON = '这项任务还没有开始阅读，没有可以重做的部分；可以取消它，再重新开始任务';
/** Once the editor confirmed 取消任务 nothing more is offered: the Run is stopping. */
export const RUN_CONTROL_CANCELLING_REASON = '已在取消：正在进行的这一步会被中止，此后不再发送任何内容';
/** While the Run pauses, 取消任务 waits for it to have stopped. */
export const RUN_CONTROL_PAUSING_REASON = '正在暂停：正在进行的这一步完成后停下';
/** What the analysis never does, so there is nothing a cancellation could leave committed (CTRL-007). */
export const CANCELLATION_NO_EFFECTS = '这项分析不改稿，没有需要撤回的受控动作。';

const STAGE_WORDS: Readonly<Record<'cross-unit-reduction' | 'assurance-sampling' | 'run-report-reflection', string>> = {
  'cross-unit-reduction': '跨单元归纳',
  'assurance-sampling': '保证抽样',
  'run-report-reflection': '运行反思',
};

/**
 * The Cancellation Impact Summary of the Book's baseline Run (CTRL-004; interaction-spec § Control invariants): the
 * future work that stops, what is kept, the committed Effects there are none of, and the one turn whose answer is
 * not back yet — read from the Run Liveness Signal, so it names exactly where the Run stands.
 */
export function baselineCancellationImpact(
  run: NonNullable<BaselineAnalysisProjection['run']>,
  update: TaskPlanRunControlProjection['update'] = null,
  kept: {
    unitsSettled: number | null;
    unitsTotal: number;
    bindingHolds?: boolean;
    waiting?: ReadonlyArray<{ unitOrdinal: number; answered: boolean }>;
    /** The kept ranges whose sent requests' results cannot be known (Issue #51, S16c): each stays its own gap. */
    unconfirmed?: ReadonlyArray<number>;
  } | null = null,
): ReadonlyArray<string> {
  // An update Run reads only the ranges it recomputes: the rest it names as such, and the ranges it reuses are kept.
  const reusedKept = update === null || update.reusedUnits === 0 ? '' : `，连同沿用上一份分析的 ${update.reusedUnits} 个阅读范围，`;
  // The ranges not read yet stop with the steps after them — named only when there are any.
  const restOf = (count: number): string => count === 0 ? '' : update === null ? `其余 ${count} 个阅读范围和` : `其余 ${count} 个要重新分析的阅读范围和`;
  const progress = run.progress;
  const asked = kept?.waiting ?? [];
  const unconfirmed = kept?.unconfirmed ?? [];
  const activeUnits = progress?.stage !== 'units' ? [] : progress.inFlightUnits?.map((unit) => unit.unitOrdinal) ??
    (progress.currentUnitOrdinal === null ? [] : [progress.currentUnitOrdinal]);
  const inFlight = activeUnits.length > 0;
  const liveRemaining = progress === null ? 0 : Math.max(0, progress.unitsTotal - progress.unitsSettled - asked.length - activeUnits.length);
  const stops = progress === null ? '这项任务已经停下；' : progress.stage !== 'units'
    ? `正在进行的${STAGE_WORDS[progress.stage]}会被中止，回答已传回的照常计入；之后的步骤都不再进行，不再发送任何内容。`
    : inFlight
      ? `停在正在读的第 ${activeUnits.join('、')} 个阅读范围；${restOf(liveRemaining)}之后的归纳、抽样都不再进行，不再发送任何内容。`
      : `在这两个阅读范围之间停止；${restOf(liveRemaining)}之后的归纳、抽样都不再进行，不再发送任何内容。`;
  // The existing redo caller supplies only aggregate progress. Preserve that disclosure without inventing zero
  // waiting/unknown counts; the cancellation owner supplies both arrays, even when they are empty.
  if (progress === null && kept !== null && kept.waiting === undefined && kept.unconfirmed === undefined) {
    const { unitsSettled, unitsTotal } = kept;
    const stopped = run.state === 'paused' || run.state === 'resumable' || run.state === 'awaiting-clarification';
    if (stopped && (unitsSettled === null || unitsSettled === 0)) {
      return [(unitsSettled === null
        ? '这项任务已经停下，它已保存的阅读进度无法核对；取消后不会发送任何内容，也不会形成结果集修订版。'
        : '这项任务还没有读完任何阅读范围；取消后不会发送任何内容，也不会形成结果集修订版。') + CANCELLATION_NO_EFFECTS];
    }
    const stops = unitsSettled === null || unitsSettled === 0
      ? 'AI7 上次关闭时这项任务没有结束，现在也没有在运行；取消只结束这条运行记录，不会再发送任何内容。'
      : `${stopped ? '这项任务已经停下' : 'AI7 上次关闭时这项任务没有结束，现在也没有在运行'}；${restOf(Math.max(0, unitsTotal - unitsSettled))}之后的归纳、抽样都不再进行，不再发送任何内容。`;
    const consequence = unitsSettled === null ? '它已保存的阅读进度无法核对，不会形成结果集修订版。'
      : unitsSettled === 0 ? '它还没有读完任何阅读范围，不会形成结果集修订版。'
        : kept.bindingHolds === false
          ? `执行绑定已经变化，已读完的 ${unitsSettled} 个阅读范围不能整理成结果集修订版；这次取消不会形成修订版。`
          : `已读完的 ${unitsSettled} 个阅读范围的结果与缺口${reusedKept}会保留在一份新的结果集修订版里，没读到的记为未尝试；这份修订版会成为这本书最新的分析。`;
    return [stops + consequence + CANCELLATION_NO_EFFECTS];
  }
  if (kept !== null && (progress === null || asked.length > 0 || unconfirmed.length > 0)) {
    const answered = asked.filter((entry) => entry.answered).length;
    // unitsSettled already includes unknown outcomes: subtract them once, never describe them as read or unattempted.
    const read = kept.unitsSettled === null ? null : Math.max(0, kept.unitsSettled - unconfirmed.length);
    const remaining = kept.unitsSettled === null ? null : Math.max(0, kept.unitsTotal - kept.unitsSettled - asked.length - (inFlight ? 1 : 0));
    const carried = kept.bindingHolds !== false && read !== null;
    const consequence = read === null ? '已保存的阅读进度无法核对，这次取消不会形成结果集修订版。'
      : read === 0 && asked.length === 0 && unconfirmed.length === 0 ? '这项任务还没有读完任何阅读范围，不会形成结果集修订版。'
        : !carried ? '执行绑定已经变化，这次取消不会形成结果集修订版。'
        : `已读结果与这些缺口${reusedKept}会保留在一份新的结果集修订版里，没读到的记为未尝试；这份修订版会成为这本书最新的分析。`;
    // The first, bounded entry is the complete decision summary even at the wire guard's minimum share.
    // Each subsequent entry names one exact range, so the existing list pager can always advance.
    return [
      `${stops}${read === null ? '已读完数量无法核对' : `已读完 ${read} 个阅读范围`}，等你回答 ${asked.length - answered} 个，你已回答但尚未续行 ${answered} 个，结果未知 ${unconfirmed.length} 个，${remaining === null ? '未尝试数量无法核对' : `未尝试 ${remaining} 个`}。${progress === null ? '取消后，之后的归纳、抽样都不再进行，不再发送任何内容；' : ''}等待回答的范围不再重试，结果未知的请求不会再发，仍记为结果未知的单元缺口，不记为未尝试。${consequence}${CANCELLATION_NO_EFFECTS}${inFlight ? '正在等待的那一轮模型请求会被中止；回答已传回的照常计入，否则该阅读范围记为结果未知的缺口，不会再发。' : ''}`,
      ...asked.map((entry) => `第 ${entry.unitOrdinal} 个阅读范围${entry.answered ? '你已回答，但还没有按回答接着做' : '在等你的回答'}；取消后不再重试${carried ? '，在这份修订版里记为缺口。' : '。'}`),
      ...unconfirmed.map((ordinal) => `第 ${ordinal} 个阅读范围的请求已发出、结果未知；不会再发，${carried ? '在这份修订版里' : ''}记为结果未知的单元缺口，不记为未尝试。`),
    ];
  }
  // Admitted and waiting its turn: nothing read yet — unless it is a Run going on from what it kept.
  if (run.state === 'admitted' && (progress === null || progress.unitsSettled === 0)) {
    return [`这项任务还没有开始阅读；取消后不会发送任何内容，也不会形成结果集修订版。${CANCELLATION_NO_EFFECTS}`];
  }
  if (progress === null) {
    // No execution of this service holds the Run: AI7 closed while it ran, and its unit results were never kept.
    return [[
      'AI7 上次关闭时这项任务没有结束，现在也没有在运行；取消只结束这条运行记录，不会再发送任何内容。',
      '它已读完的阅读范围的结果没有保存下来，不会形成结果集修订版。',
      CANCELLATION_NO_EFFECTS,
    ].join('')];
  }
  const settled = `已读完的 ${progress.unitsSettled} 个阅读范围${inFlight ? '和正在读的这一个' : ''}的结果与缺口${reusedKept}会保留在一份新的结果集修订版里，没读到的记为未尝试；这份修订版会成为这本书最新的分析。`;
  return [[
    stops,
    settled,
    CANCELLATION_NO_EFFECTS,
    ...(inFlight ? ['正在等待的那一轮模型请求会被中止；回答已传回的照常计入，否则该阅读范围记为结果未知的缺口，不会再发。'] : []),
  ].join('')];
}

/**
 * The controls and activity of the Book's baseline Run while it is under way (AUTH-010, AUTH-011): 取消任务 with its
 * summary, and 暂停 and 改计划重做 with the reasons they are not offered yet. `null` once the Run has ended, and
 * before it was admitted — a Run waiting for the network has its own 取消 (Issue #502).
 */
function baselineRunControl(projection: BaselineAnalysisProjection, stopped?: BaselineStoppedRunFacts,
  liveCancellation: BaselineCancellationRanges | null = null): TaskPlanRunControlProjection | null {
  const run = projection.run;
  if (run === null) return null;
  const under = run.state === 'admitted' || run.state === 'executing' || run.state === 'cancelling' || run.state === 'pausing' ||
    run.state === 'paused' || run.state === 'resumable' || run.state === 'awaiting-clarification';
  if (!under) return null;
  const waitsForAnswer = run.state === 'awaiting-clarification';
  const held = run.progress !== null;
  // Stopping at the editor's word while an execution holds it. One AI7 left 正在取消 when it closed has none, and is
  // offered 取消任务 again, which settles it at once.
  const cancelling = run.state === 'cancelling' && held;
  const pausing = run.state === 'pausing' && held;
  // What its checkpoints kept, read by the store for a Run nothing executes, with whether this launch can still carry it;
  // a stopped one — paused, left 可续行, or waiting for the editor's answer — continues from it.
  const kept = held || stopped === undefined ? null : {
    unitsSettled: stopped.unitsSettled, unitsTotal: stopped.unitsTotal, bindingHolds: stopped.bindingHolds, waiting: stopped.waiting,
    unconfirmed: stopped.outcomeUnknown?.units.map((unit) => unit.unitOrdinal) ?? [],
  };
  const continuation = kept !== null && (run.state === 'paused' || run.state === 'resumable' || waitsForAnswer) ? {
    unitsSettled: kept.unitsSettled, unitsTotal: kept.unitsTotal,
    // Ranges the editor answered that no checkpoint has settled since: 续行 carries those answers out first (Issue #784).
    pendingAnswerUnits: (kept.waiting ?? []).filter((entry) => entry.answered).map((entry) => entry.unitOrdinal),
  } : null;
  const counts = projection.update?.reusePlan?.counts ?? null;
  const update = counts === null ? null : { manuscriptUnits: projection.coverageManifest?.units.length ?? counts.recomputed + counts.reused, reusedUnits: counts.reused };
  const recordedTokens = run.progress?.recordedTokens ?? stopped?.recordedTokens;
  return {
    runRecordId: run.runRecordId,
    executionSpanCount: run.attempt?.spans.length ?? 0,
    ...(stopped?.stopReason === undefined ? {} : { stopReason: stopped.stopReason, stopAt: stopped.stopAt }),
    cancelling,
    pausing,
    cancel: {
      ...(recordedTokens === undefined ? {} : { recordedTokens }),
      reason: cancelling ? RUN_CONTROL_CANCELLING_REASON : pausing ? RUN_CONTROL_PAUSING_REASON : null,
      impact: cancelling || pausing ? [] : baselineCancellationImpact(run, update, run.progress !== null && liveCancellation !== null
        ? { unitsSettled: run.progress.unitsSettled, unitsTotal: run.progress.unitsTotal, ...liveCancellation } : kept),
    },
    // CTRL-001 and CTRL-008: a Run executing its units, or admitted and waiting its turn, pauses in one click.
    pause: { reason: (run.state === 'executing' || run.state === 'admitted') && held ? null : RUN_CONTROL_PAUSE_REASON },
    // A Run waiting for the editor's answer goes on when they answer (CLAR-006), never by 续行.
    // 结果待确认 (Issue #51, S16c; ADR 0034, CONT-011, CONT-016) has no 续行: the Run never goes on from it.
    resume: continuation === null || waitsForAnswer || stopped?.outcomeUnknown?.stopped === true ? null : { reason: stopped!.blockers.length === 0 ? null : stopped!.blockers.join('') },
    redo: {
      reason: stopped?.outcomeUnknown?.stopped === true && kept !== null ? OUTCOME_UNKNOWN_NO_REDO
        : continuation === null ? RUN_CONTROL_REDO_REASON : runBegan(run) ? null : RUN_CONTROL_REDO_NOT_BEGUN_REASON,
    },
    activity: run.progress,
    executingSince: run.transitions.find((transition) => transition.state === 'executing')?.recordedAt ?? null,
    continuation,
    update,
    accountLimit: run.state === 'resumable' && stopped?.accountLimit != null
      ? { unitOrdinal: stopped.accountLimit.unitOrdinal, condition: stopped.accountLimit.condition }
      : null,
    outcomeUnknown: kept !== null && stopped?.outcomeUnknown != null
      ? { units: stopped.outcomeUnknown.units.map((unit) => ({ unitOrdinal: unit.unitOrdinal, attempts: unit.attempts })), stopped: stopped.outcomeUnknown.stopped }
      : null,
  };
}

/**
 * 改计划重做's own sentence for the Task it prepared (Issue #422, S76c): how many ranges already read it carries — what
 * the redone Run read, and on an update what it carried itself — and how many it reads; or, carrying none, that it
 * starts from the beginning.
 */
export function redoGoalSentence(counts: AnalysisReusePlanCounts | null): string {
  // Carrying nothing says only that: the Run it redoes may have read ranges this launch could not carry (S76c).
  return counts === null || counts.reused === 0
    ? '改计划重做：不沿用上一次运行的结果，这次从头读'
    : `改计划重做：沿用已读完的 ${counts.reused} 个阅读范围，接着读其余 ${counts.recomputed} 个`;
}

/** Whether a Run began reading its units: a Run that stopped or was cancelled before it did has nothing to redo from. */
function runBegan(run: NonNullable<BaselineAnalysisProjection['run']>): boolean {
  return run.transitions.some((transition) => transition.state === 'executing');
}

/**
 * 改计划重做 (Issue #422, plan slice S76c; V2-UX-AUTH-010, CONT-013), while it can be made: on a stopped Run — which it
 * cancels first, so its summary says what stops, what is kept and what comes next — and on a Run the editor cancelled
 * after it began, which it redoes at once. What the Run kept, it forms — once cancelled — into the partial revision
 * the new Task carries, read again wherever it is not closed (同步到当前稿件); a Run that kept nothing is redone as
 * the Task it was, the same way over the same range, or the first baseline again.
 */
function baselineRedo(projection: BaselineAnalysisProjection, stopped?: BaselineStoppedRunFacts): TaskPlanRedoProjection | null {
  const run = projection.run;
  if (run === null) return null;
  const cancelledAfterStart = run.state === 'cancelled' && runBegan(run);
  // A stopped Run — paused, left 可续行, or waiting for the editor's answer — is redone only once it began reading: one
  // paused while it waited its turn, or left 可续行 before it read, ends 已取消 as a wait does, which nothing redoes (the
  // store refuses it too).
  const stoppedRun = (run.state === 'paused' || run.state === 'resumable' || run.state === 'awaiting-clarification') && stopped !== undefined && runBegan(run);
  // 调整预算并重做 (Issue #51, S16a; MODEL-017): a Run the ceiling stopped has ended, its partial revision formed, so it is
  // redone at once, as a cancelled one is — neither 续行 nor 重试 is offered for it.
  const budgetReached = run.state === 'interrupted' && projection.taskOutcome?.stop?.reason === 'run-budget-ceiling-reached';
  if (!cancelledAfterStart && !stoppedRun && !budgetReached) return null;
  // 结果待确认 itself is never redone (Issue #51, S16c; CONT-011): 取消任务 settles it first.
  if (stoppedRun && stopped!.outcomeUnknown?.stopped === true) return null;
  // A stopped Run's kept ranges are carried only while this launch can still form them into its partial revision.
  const carries = stoppedRun
    ? (stopped!.unitsSettled ?? 0) > 0 && stopped!.bindingHolds
    : projection.resultSetRevision?.provenance.runRecordId === run.runRecordId;
  const update = carries
    ? { mode: 'sync-current' as const, selectedRange: null }
    : projection.update === null ? null : { mode: projection.update.mode, selectedRange: projection.update.selectedRange };
  const prepare = { goal: update === null ? BASELINE_ANALYSIS_TASK_GOAL : BASELINE_ANALYSIS_MODE_GOALS[update.mode], update, redoOf: run.runRecordId };
  if (!stoppedRun) return { summary: [], prepare };
  // Ranges kept as 结果待确认 gaps (Issue #51, S16c) are counted apart from the ranges read, never as read.
  const unconfirmed = stopped!.outcomeUnknown?.units.map((unit) => unit.unitOrdinal) ?? [];
  const kept = (stopped!.unitsSettled ?? 0) - unconfirmed.length;
  // 同步到当前稿件 reuses the ranges the Run read to a result and reads its gaps again.
  const closed = stopped!.unitsClosed ?? 0;
  const total = stopped!.unitsTotal;
  const next = !carries || closed === 0
    ? update === null || update.mode === 'sync-current'
      ? '然后准备一项新任务，从头读；开始之前可以先改计划。'
      : '然后准备一项新任务，照原来的方式再做一次；开始之前可以先改计划。'
    : closed === kept
      ? `然后准备一项新任务：沿用这 ${kept} 个阅读范围的结果，接着读其余 ${total - kept} 个；开始之前可以先改计划。`
      : `然后准备一项新任务：沿用其中有结果的 ${closed} 个阅读范围，其余 ${total - closed} 个（含留下缺口的 ${kept - closed} 个）重新读；开始之前可以先改计划。`;
  return {
    summary: [
      stopped!.unitsSettled === null
        ? '这项任务会在这里停下并取消；它已保存的阅读进度无法核对，不会形成结果集修订版。'
        : kept === 0
          ? '这项任务会在这里停下并取消；它还没有读完任何阅读范围，不会形成结果集修订版。'
          : carries
            ? `这项任务会在这里停下并取消；已读完的 ${kept} 个阅读范围${unconfirmedApart(unconfirmed.length)}保留在一份新的结果集修订版里，没读到的记为未尝试。`
            : `这项任务会在这里停下并取消；执行绑定已经变化，已读完的 ${kept} 个阅读范围${unconfirmedApart(unconfirmed.length)}不能沿用，不会形成结果集修订版。`,
      next,
      // 结果待确认 (Issue #51, S16c): the new Task reads them again, and says so before it is started.
      ...(unconfirmed.length === 0 ? [] : [resendDisclosure(unconfirmed)]),
      CANCELLATION_NO_EFFECTS,
      '新任务由你开始，不会自己运行。',
    ],
    prepare,
  };
}

/**
 * What the store reads of a Run nothing executes for the drawer (Issue #422, S76b): how many of the units it submits it
 * kept — `null` when that progress no longer reads back — and, for a stopped Run, why 续行 cannot go on now, if it
 * cannot: the plan moved, its progress no longer reads back, or, read by the service, the model service, the network
 * or the slot.
 */
/** `（另有 M 个结果待确认）` beside a count of ranges read (Issue #51, S16c), or nothing when there are none. */
function unconfirmedApart(count: number): string {
  return count === 0 ? '' : `（另有 ${count} 个结果未知）`;
}

/**
 * 结果待确认 after the Run that left it ended (Issue #51, S16c; CONT-011): the ranges this Task recomputes whose predecessor
 * revision holds them as `outcome-unknown` gaps — their earlier request was sent and may have been processed and billed —
 * named in the Plan Preview with what this Task does about them; `null` when it recomputes none. The store matches them by
 * content key (`resendUnitsOf`), whatever the reason each is recomputed.
 */
function baselineResend(units: ReadonlyArray<number> | undefined): TaskPlanProjection['resend'] {
  return units === undefined || units.length === 0 ? null : { units: [...units], statement: resendDisclosure(units) };
}

/** Read-only cancellation detail; never continuation, redo or binding authority for an active Run. */
export interface BaselineCancellationRanges {
  readonly waiting: ReadonlyArray<{ readonly unitOrdinal: number; readonly answered: boolean }>;
  readonly unconfirmed: ReadonlyArray<number>;
}

export interface BaselineStoppedRunFacts {
  /** The units that asked the editor and have not settled since, and whether each was answered (Issue #422, S76d). */
  readonly waiting: ReadonlyArray<{ readonly unitOrdinal: number; readonly answered: boolean }>;
  readonly unitsSettled: number | null;
  /** Of those, the units it read to a result, which a redo carries; its gaps it reads again. */
  readonly unitsClosed: number | null;
  readonly recordedTokens?: number;
  readonly unitsTotal: number;
  readonly blockers: ReadonlyArray<string>;
  /**
   * Whether this launch can still carry the Run under the Execution Binding it persisted (Issue #422, S76c): go on
   * with it, or form what it kept into its partial revision when it is cancelled. Read by the service.
   */
  readonly bindingHolds: boolean;
  readonly stopReason?: import('../shared/protocol.js').ResumableStopReason;
  readonly stopAt?: string;
  /** The provider's account limit stopped the Run (Issue #51, S16b), in the provider's words; absent or `null` otherwise. */
  readonly accountLimit?: { readonly condition: string; readonly unitOrdinal: number | null } | null;
  /**
   * 结果待确认 (Issue #51, S16c): the ranges the stopped Run holds whose sent requests' results cannot be known, with how often
   * each was sent and the gap's own words, and whether the Run stopped 结果待确认 itself; absent or `null` when it holds none.
   */
  readonly outcomeUnknown?: {
    readonly units: ReadonlyArray<{ readonly unitOrdinal: number; readonly attempts: number; readonly reason: string }>;
    readonly stopped: boolean;
  } | null;
}

/** 续行's own words when the service cannot let the Run go on now (CONT-015): each names what it waits for. */
export const RESUME_BLOCKED_CONNECTION = '模型未连接：续行要发送到模型服务，所需的凭据还没有就绪；连接好之后才能续行。';
export const RESUME_BLOCKED_OFFLINE = '离线：续行要连到模型服务，而这台设备现在没有网络；联网后再续行。';
/** The Run's persisted binding no longer reads the same under this launch (CONT-016): the way on is 改计划重做. */
export const RESUME_BLOCKED_BINDING = '这次运行授权时的执行绑定已经变化（模型服务、路由、策略或 AI7 版本不同），不能照原样续行；请改计划重做。';

/** An answer's own words when the service cannot take the Run on now (CLAR-006): each names what it waits for. */
export const ANSWER_BLOCKED_CONNECTION = '模型未连接：按回答接着做要发送到模型服务，所需的凭据还没有就绪；连接好之后再回答。';
export const ANSWER_BLOCKED_OFFLINE = '离线：按回答接着做要连到模型服务，而这台设备现在没有网络；联网后再回答。';

/** The drawer's plan with the service's own reasons an answer must wait added to each open question's (CLAR-006). */
export function withAnswerBlockers(plan: TaskPlanProjection, blockers: ReadonlyArray<string>): TaskPlanProjection {
  if (plan.state.key !== 'awaiting-clarification' || blockers.length === 0) return plan;
  return {
    ...plan,
    clarifications: plan.clarifications.map((card) => card.state !== 'open' ? card : {
      ...card,
      answerable: { reason: [card.answerable.reason, ...blockers].filter((entry): entry is string => entry !== null).join('') },
    }),
  };
}

/** The drawer's plan with the service's own reasons 续行 must wait added to the stopped Run's (CONT-015). */
export function withResumeBlockers(plan: TaskPlanProjection, blockers: ReadonlyArray<string>): TaskPlanProjection {
  const control = plan.runControl;
  if (control === null || control.resume === null || blockers.length === 0) return plan;
  // Each reason is a sentence of its own, ending with its full stop, so they run on as Chinese does.
  const reason = [control.resume.reason, ...blockers].filter((entry): entry is string => entry !== null).join('');
  return { ...plan, runControl: { ...control, resume: { reason } } };
}

// ---- a Review Run ---------------------------------------------------------------------------------------

function reviewState(facts: ReviewRunPlanFacts): TaskPlanProjection['state'] {
  switch (facts.state) {
    case 'prepared':
      return facts.staleReasons.length > 0 ? { key: 'changed', label: '计划已变化' } : { key: 'ready', label: '尚未开始' };
    case 'running':
      return { key: 'running', label: '运行中' };
    case 'settled':
      return { key: 'settled', label: '已完成' };
    // 联网后开始任务 (Issue #760, S74c): the label says what it waits for once the service has looked (`withWaitingReason`).
    case 'waiting':
      return { key: 'waiting', label: facts.waitingIdle === true ? RUN_WAITING_IDLE_LABEL : WAITING_LABELS.network };
    // Its plan moved while it waited (OFF-008): it never started.
    case 'plan-moved':
      return { key: 'plan-moved', label: PLAN_MOVED_LABEL };
    case 'partial':
      return { key: 'stopped', label: facts.canContinue ? '中途停止 · 可继续审阅' : '中途停止' };
    case 'failed':
      return { key: 'stopped', label: '运行失败' };
    // A Series Retrieval Exclusion stopped it (Issue #64, S29b; SER-024), and the editor may then have cancelled it.
    // …or a material behind its pinned 本社审阅偏好 version was 停止今后使用 (Issue #912; LAUD-008): its own words then.
    case 'scope-changed':
      return { key: 'stopped', label: facts.stateLabel === LEARNING_INFLUENCE_WITHDRAWN_LABEL ? LEARNING_INFLUENCE_WITHDRAWN_LABEL : SERIES_RETRIEVAL_SCOPE_CHANGED_LABEL };
    case 'cancelled':
      return { key: 'stopped', label: '已取消' };
  }
}

function frozenCeiling(components: Readonly<Record<string, unknown>>): RunBudgetCeilingState {
  const provider = components['provider-resolution-plan'];
  const ceiling = typeof provider === 'object' && provider !== null ? (provider as { runBudgetCeiling?: unknown }).runBudgetCeiling : undefined;
  if (typeof ceiling === 'object' && ceiling !== null && (ceiling as { kind?: unknown }).kind === 'tokens') {
    const maxTotalTokens = (ceiling as { maxTotalTokens?: unknown }).maxTotalTokens;
    if (typeof maxTotalTokens === 'number') return { kind: 'tokens', maxTotalTokens };
  }
  return 'unset';
}

function frozenRoute(components: Readonly<Record<string, unknown>>): { kind: string; model: string; reasoningEffort?: string } {
  const provider = components['provider-resolution-plan'];
  const route = typeof provider === 'object' && provider !== null ? (provider as { executionRoute?: unknown }).executionRoute : undefined;
  if (typeof route === 'object' && route !== null) {
    const { kind, model, reasoningEffort } = route as { kind?: unknown; model?: unknown; reasoningEffort?: unknown };
    return { kind: typeof kind === 'string' ? kind : 'none', model: typeof model === 'string' ? model : '',
      ...(typeof reasoningEffort === 'string' ? { reasoningEffort } : {}) };
  }
  return { kind: 'none', model: '' };
}

/** The plan's words when the house has 本社审阅偏好 lines the selected rule does not let leave the machine (Issue #911). */
export const HOUSE_PREFERENCE_CLOSED = '本社审阅偏好未启用：当前策略未开放';
/** What a Run reading 本社审阅偏好 does not do with it: advice, never a rule (Issue #911). */
export const HOUSE_PREFERENCE_NOT_RULE = '不把本社审阅偏好当作规则：它只作参考，不改变审阅类别、条款或编辑定稿';

/**
 * The plan of one Review Run: one step per category — its findings become marks on the manuscript — and
 * the 审阅报告 the Run's findings are summed up in (D7). A Review Run has no revision route (S69): a plan
 * that moved before the one approval is reported with the refusal's own reason, and a category the Run
 * refused at its turn with the reason it recorded (D8).
 */
export function reviewRunPlan(input: {
  bookId: string;
  facts: ReviewRunPlanFacts;
  bookTitle: string;
  blocks: ReadonlyArray<ManifestBlockInput>;
}): TaskPlanProjection {
  const { facts, bookTitle, blocks } = input;
  const local = facts.localPlan;
  // A composite (Issue #1173) is one Task: 确定性检查 is its first category, the others run under the composite's shares.
  const composite = facts.composite;
  const localOnly = local !== undefined && composite === undefined;
  const isLocal = (category: ReviewRunPlanFacts['categories'][number]): boolean => local !== undefined && category.categoryId === 'local-text-check';
  const scope = facts.scope;
  const reading = scope.kind === 'whole' ? readRange(blocks, null)
    : scope.selectedRange !== null ? readRange(blocks, scope.selectedRange) : null;
  const position = scope.kind === 'changed' ? '改动过的章' : reading === null ? scope.label : positionLabel(reading);
  const members = facts.synthesis === undefined ? facts.categories : [...facts.categories, facts.synthesis];
  const categories = members.filter(category => category.categoryId !== 'run-synthesis');
  const synthesis = members.find(category => category.categoryId === 'run-synthesis');
  const materials = facts.materials ?? [];
  // 本社审阅偏好 (Issue #911): each category that reads it names the version; a closed rule says so once.
  const preferences = facts.housePreferences ?? [];
  const preferenceLines = facts.housePreferences === undefined ? [] : preferences.length === 0 ? [HOUSE_PREFERENCE_CLOSED]
    : preferences.map(({ categoryLabel, preference }) => `${categoryLabel}：参考${housePreferenceLabel(preference)}`);
  const instructionSent = tasksWithInstruction(facts);
  const preferenceSent = preferences.length === 0 ? instructionSent : instructionSent + `，以及${[...new Set(preferences.map(({ preference }) => `本社审阅偏好 v${preference.ordinal}`))].join('、')}的摘录`;
  const tasks = members.filter((category) => category.task !== null);
  const procedures = [...new Set(categories.map((category) => category.procedure.title))];
  const firstProcedure = procedures[0] ?? '审阅工序';
  const budgetTasks = tasks.filter(category => category.categoryId !== 'run-synthesis');
  const ceilings = budgetTasks.map((category) => frozenCeiling(category.task!.components));
  const route = tasks.length === 0 ? null : frozenRoute(tasks[0]!.task!.components);
  const destinations = [...new Set(tasks.map(category => frozenRoute(category.task!.components))
    .filter(value => MODEL_SERVICE_ROUTES.some(remote => remote === value.kind)).map(planModelDestination))].join('、');
  const live = MODEL_SERVICE_ROUTES.some((remote) => remote === route?.kind);
  const production = tasks.some((category) => (category.task!.components['provider-resolution-plan'] as { remoteBinding?: { providerProcessing?: { operationalScope?: unknown } } }).remoteBinding?.providerProcessing?.operationalScope === 'ordinary-production');
  const allSet = ceilings.length > 0 && ceilings.every((ceiling) => ceiling !== 'unset');
  const ceilingTotal = ceilings.reduce((total, ceiling) => total + (ceiling === 'unset' ? 0 : ceiling.maxTotalTokens), 0);
  const sharedCeiling = ceilings.reduce((most, ceiling) => Math.max(most, ceiling === 'unset' ? 0 : ceiling.maxTotalTokens), 0);
  const unitsRead = tasks.reduce((total, category) => total + category.task!.plan.recomputed, 0);
  const refused = categories.filter((category) => category.state === 'refused');
  const reasons = facts.state === 'prepared'
    ? facts.staleReasons
    // A Run whose plan moved while it waited to start once online (Issue #760): every category records the one reason.
    : facts.state === 'plan-moved'
      ? [...new Set(refused.map((category) => category.detail ?? category.stateLabel))]
      : refused.map((category) => `「${category.label}」没有开始：${category.detail ?? category.stateLabel}`);
  const riskPoints = categories.some((category) => category.riskPointsOnly);
  const scopeWords = scope.kind === 'whole' ? '全书' : scope.kind === 'changed' ? '改动过的章' : scope.kind === 'selection' ? '所选段落' : position;
  // What a range review reads (Issue #423 review, P2-1): the reading ranges its categories read again, as context. A 当前选区 Run
  // marks only what lies on the selected paragraphs (P1-1); the leads read no manuscript text at all.
  const spans = scope.kind === 'whole' || scope.kind === 'changed' ? null
    : readSpansLabel(tasks.flatMap((category) => frozenReadSpans(category.task!.components)));
  const selection = scope.kind === 'selection';
  // The bar (Issue #420, S74a): the one approval binds every Task-backed category's exact digest, and the
  // route every category froze decides whether starting needs a model connection. A Run has no revision
  // route, so a plan that moved is only ever `changed`; the leads alone need nothing and start as they are.
  const routes = tasks.map((category) => frozenRoute(category.task!.components).kind);
  const needsModelConnection = routes.some((kind) => MODEL_SERVICE_ROUTES.some((remote) => remote === kind));
  const webSearchLabels = [...new Set(tasks.flatMap((category) => {
    const frozen = category.task!.components['web-tools-backend'] as import('../shared/protocol.js').FrozenWebToolsBackend | undefined;
    return frozen === undefined ? [] : [webSearchLabel(frozen)];
  }))];
  const start: TaskPlanStartProjection = facts.state !== 'prepared' || facts.authorizedAt !== null
    ? startedBar(needsModelConnection)
    : facts.staleReasons.length > 0
      ? { readiness: 'changed', needsModelConnection, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null }
      : {
          readiness: routes.includes('none') ? 'no-route' : 'ready',
          needsModelConnection,
          planEnvelopeDigest: null,
          categoryDigests: [...(local === undefined ? [] : [{ categoryId: 'local-text-check', planEnvelopeDigest: local.digest }]),
            ...tasks.filter(category => category.categoryId !== 'run-synthesis').map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.task!.planEnvelopeDigest }))],
          reconfirm: null,
        };
  const built: TaskPlanProjection = {
    bookId: input.bookId,
    kind: 'review-run',
    ref: facts.reviewRunId,
    wording: {
      ...(composite === undefined ? {} : { goal: [`按工序《${composite.title}》`, { technical: `第 ${composite.procedure.version} 版` }, `依次审阅${scopeWords}：${categories.map((category) => category.label).join(' → ')}`],
        procedure: [composite.title, { technical: ` 第 ${composite.procedure.version} 版` }] }),
      reference: [...categories.map((category) => [category.label, '：',
        ...category.guidelineDocuments.flatMap((document) => [document.title, { technical: `（第 ${document.version} 版）` }, ' · ']),
        category.procedure.title, { technical: `（第 ${category.procedure.version} 版）` }]),
        ...materials.map((material) => [taskMaterialReferenceLine(material)]),
        ...(facts.housePreferences === undefined ? [] : preferences.length === 0 ? [[HOUSE_PREFERENCE_CLOSED]] : preferences.map(({ categoryLabel }) => [`${categoryLabel}：参考本社审阅偏好`])),
        ...(materials.length === 0 ? [] : [['资料库资料只供调用模型的审阅类别参考；事实核查与只读已有线索的类别不参考这些资料。']])],
      ...(preferences.length === 0 ? {} : {
        scopeSend: [facts.materialsRefusedLive === true && materials.length > 0 ? '不发送任何内容；这份计划列了资料库资料，当前运行范围不能把它们发送给模型，这份计划不能开始'
          : tasks.length === 0 || !live ? materials.length === 0 ? '不发送任何内容' : '不发送任何内容；上面列出的资料库资料也只在本机读取'
            : `所读范围内的稿件正文（${spans ?? scopeWords}）和所选类别的规范条款${materials.length === 0 ? '' : '，以及上面列出的资料库资料原文'}，以及本社审阅偏好的摘录${instructionSent}`],
        serviceSend: [localOnly ? '本机读取冻结的所选正文，不发送任何内容' : route === null ? '只读基线分析的线索，不发送任何内容' : live ? `所读范围内的稿件正文（${spans ?? scopeWords}）和所选类别的规范条款，以及本社审阅偏好的摘录${instructionSent}，发往 ${destinations}` : NOTHING_SENT],
      }),
    },
    state: reviewState(facts),
    planVersion: null,
    goal: {
      sentence: composite === undefined ? `按 ${categories.length} 类审阅${scopeWords}：${categories.map((category) => category.label).join('、')}`
        : `按工序《${composite.title}》第 ${composite.procedure.version} 版依次审阅${scopeWords}：${categories.map((category) => category.label).join(' → ')}`,
      chips: {
        book: bookTitle,
        position,
        selectedGraphemes: reading?.graphemes ?? null,
        taskInputRevision: facts.inputRevision.revisionLabel,
        procedure: composite !== undefined ? `${composite.title} 第 ${composite.procedure.version} 版` : procedures.length <= 1 ? firstProcedure : `${firstProcedure} 等 ${procedures.length} 个工序`,
      },
      savedForEdits: facts.inputRevision.createdForDirtyJournal,
    },
    scope: {
      process: `《${bookTitle}》${position}${reading === null ? '' : ` · ${groupedCount(reading.graphemes)} 字`} · ${categories.length} 个类别` +
        (spans === null ? (selection ? '；只在所选段落上标出发现' : '') : selection ? `；读取 ${spans} 作为上下文，只在所选段落上标出发现` : `；读取 ${spans}`),
      reference: [...categories.map((category) => isLocal(category) ? category.basisStatement : category.modelFree
        ? `${category.label}：基线分析的前后不一致线索与未决事项`
        : category.guidelineDocuments.length === 0
          ? `${category.label}：${category.procedure.title}（第 ${category.procedure.version} 版）`
          : `${category.label}：${category.guidelineDocuments.map((document) => `${document.issuer}《${document.title}》第 ${document.version} 版`).join('、')}`), ...materials.map(taskMaterialReferenceLine), ...preferenceLines,
        ...(materials.length === 0 ? [] : ['资料库资料只供调用模型的审阅类别参考；事实核查与只读已有线索的类别不参考这些资料。'])],
      send: facts.materialsRefusedLive === true && materials.length > 0 ? '不发送任何内容；这份计划列了资料库资料，当前运行范围不能把它们发送给模型，这份计划不能开始' : tasks.length === 0 || !live ? materials.length === 0 ? '不发送任何内容' : '不发送任何内容；上面列出的资料库资料也只在本机读取' : `所读范围内的稿件正文（${spans ?? scopeWords}）和所选类别的规范条款${materials.length === 0 ? '' : '，以及上面列出的资料库资料原文'}${preferenceSent}`,
      notRead: scope.kind === 'whole' ? NOT_READ : spans === null ? `所选范围以外的正文；${NOT_READ}` : `${spans}以外的正文；${NOT_READ}`,
    },
    steps: [
      ...members.map((category): TaskPlanStepProjection => ({
        id: `category:${category.categoryId}`,
        label: category.categoryId === 'run-synthesis' ? '全书审阅统合总结' : isLocal(category) ? `本机确定性检查：${category.label}` : category.modelFree ? `读取基线分析的线索：${category.label}` : `逐章审读：${category.label}${category.deferred === true ? '（空闲时处理）' : ''}`,
        result: category.categoryId === 'run-synthesis' ? REVIEW_SYNTHESIS_PLAN_LINE : `${category.label}的发现（稿件上的标记）`,
        removable: false,
        removed: false,
      })),
      { id: 'report', label: '汇总', result: '审阅报告', removable: false, removed: false },
    ],
    participation: {
      during: NO_PARTICIPATION,
      after: '每一类完成后，它的发现立即可以处理：修改建议由你接受并应用，批注由你标记为已处理或忽略并说明',
    },
    service: {
      role: roleLabel('Main Editorial Role'),
      provider: (route === null ? '不调用模型' : live ? `${route.kind} · ${route.model}` : 'AI7 本地确定性模型适配器') + (webSearchLabels.length === 0 ? '' : ` · 联网检索 · ${webSearchLabels.join('、')}`),
      decision: (localOnly ? local.options.tables === undefined ? '本机执行五项有限识别规则，数字默认关闭；只生成可能问题批注，不表示整部标准合规' : '在本机按所选字形、词形、本社词表及本书术语表检查；机械修正由你采纳后应用，其余生成批注，数字默认关闭' : route === null
        ? '只读基线分析的线索，不调用模型'
        : live ? `${production ? '本地正式生产' : '开发者实时'}：实时传输受运行边界约束`
          : route.kind === 'none'
            ? '远程模型服务被拒绝，且没有可执行的本地路由；授权后会在派发前阻止'
            : '远程模型服务被拒绝（0 次实时传输）；由 AI7 本地确定性模型适配器执行') + ' · ' + (tasks.length === 0 ? '未联网核查' : tasks.map((category) =>
        researchDecisionLine(category.label, category.task!.researchReport, category.task!.components['web-tools-backend'] as import('../shared/protocol.js').FrozenWebToolsBackend | undefined)).join('；')),
      send: localOnly ? '本机读取冻结的所选正文，不发送任何内容' : route === null ? '只读基线分析的线索，不发送任何内容' : live ? `所读范围内的稿件正文（${spans ?? scopeWords}）和所选类别的规范条款${preferenceSent}，发往 ${destinations}` : NOTHING_SENT,
      sendCategory: outboundLabel('public-or-synthetic'),
      usage: localOnly ? '本地计算，不产生模型用量' : live && allSet && composite !== undefined ? `至多 ${groupedCount(sharedCeiling)} tokens（各成员按工序份额分用）` : live && allSet ? `至多 ${groupedCount(ceilingTotal)} tokens（${budgetTasks.length} 类合计）` : live && production ? PRODUCTION_UNSET_USAGE : NO_USAGE,
      usageIsCeiling: live && allSet,
      duration: DURATION_UNKNOWN,
      budgetCeiling: !allSet ? BUDGET_NOT_SET : composite === undefined ? `任务运行预算上限：${groupedCount(ceilingTotal)} tokens（${budgetTasks.length} 类合计）`
        : `任务运行预算上限：${groupedCount(sharedCeiling)} tokens；各成员的模型阶段按工序份额分用`,
      accountLimit: ACCOUNT_LIMIT_UNKNOWN,
    },
    outcomes: [
      ...categories.map((category) => category.riskPointsOnly
        ? `${category.label}：需人工复核的风险点（批注）`
        : `${category.label}：${category.output === 'change-suggestion' ? '修改建议' : '批注'}，标在稿件上，由你逐条处理`),
      ...(synthesis === undefined ? [] : ['全书审阅统合总结：总体评价、共性问题与处理先后，保留逐条发现供你判断']),
      '审阅报告：在审阅里生成，按版本保存',
    ],
    notDo: {
      editorial: [
        ...EDITORIAL_NOT_DO,
        scope.kind === 'whole' ? materials.length === 0 ? '不读这本书以外的内容' : '不读允许参考以外的资料' : spans === null ? '不读所选范围以外的正文' : `不读${spans}以外的正文`,
        ...(selection ? ['不在所选段落以外标出发现：所读范围里别处的发现只计数，不标在稿件上'] : []),
        ...(riskPoints ? ['不给出合规、查重或政策结论'] : []),
      ],
      technical: [...(preferences.length === 0 ? [] : [HOUSE_PREFERENCE_NOT_RULE]), ...namedNonEffects(facts.live, unitsRead === 0 ? null : unitsRead)],
    },
    boundary: {
      adaptable: tasks.map(category => {
        const edits = planEditsOf(category.task!.components['execution-plan'], Number.MAX_SAFE_INTEGER);
        return { id: 'safe-retry', label: SAFE_RETRY_ADAPTATION, removable: true,
          removed: edits.disallowedAdaptations.includes('safe-retry'), movable: false, askFirst: edits.askFirstAdaptations?.includes('safe-retry') ?? false };
      }).filter((entry, index, entries) => entries.findIndex(other => other.removed === entry.removed && other.askFirst === entry.askFirst) === index)
        .concat(tasks.some(category => category.categoryId === 'factual-review') ? [{ id: 'factual-tool-retry',
          label: '事实核查的联网检索保留核查本身的重试规则', removable: false, removed: false, movable: false, askFirst: false }] : []),
      askFirst: [...LOCKED_BOUNDARY],
    },
    edit: NOT_EDITABLE,
    drift: reasons.length === 0 ? null : {
      reasons,
      entries: [],
      resolution: facts.state === 'prepared'
        ? '审阅没有计划修订：请在「审阅」里点「返回修改」重新准备这次审阅。'
        : '没有开始的类别可以在「审阅」里新建一次审阅再审。',
    },
    technical: [
      ...(local === undefined ? [] : [{ key: 'local-plan', label: '本地检查计划', value: `${local.schema} · ${local.digest} · ${local.paragraphs} 个冻结段落` },
        ...(local.standardTables === undefined ? [] : [{ key: 'local-standard-tables', label: '本次字表与词表', value: local.standardTables.map(pin => pin.name + '（' + pin.label + '） · ' + pin.digest).join('；') || '未选择' }]),
        { key: 'local-applicability', label: '本次适用范围', value: `标点 ${local.options.punctuation} · 数字 ${local.options.numerals} · 出版物 ${local.options.publication} · 规则 ${local.options.numeralRules.join('、') || '数字未启用'} · 排除 ${local.options.excludedRanges.length} 处${local.options.tables === undefined ? '' : `${local.standardTables === undefined ? ` · 规范字表 ${local.options.tables.characters ? '启用' : '关闭'} · 异形词 ${local.options.tables.variantWords ? '启用' : '关闭'}` : ` · 本次选用 ${local.standardTables.length} 张字表与词表`} · 本社词表 ${local.options.tables.houseWordList === null ? '未选择' : '已冻结选择'} · 本书词表 ${local.options.tables.bookTerms.length} 条`}` }]),
      ...(facts.housePreferences === undefined ? [] : preferences.length === 0 ? [{ key: 'house-review-preference', label: '本社审阅偏好', value: HOUSE_PREFERENCE_CLOSED }]
        : preferences.map(({ categoryLabel, preference }, index) => ({ key: `house-review-preference:${index}`, label: '本社审阅偏好',
          value: `${categoryLabel} · ${housePreferenceLabel(preference)} · ${preference.versionId} · ${preference.materialSetDigest}` }))),
      ...(materials.length === 0 ? [] : [{ key: 'material-references', label: '资料库参考版本', value: materials.map(({ source }) => `《${source.title}》 · ${source.materialId} · 索引版本 ${source.indexDigest}`).join('；') }]),
      ...(composite === undefined ? [] : [{ key: 'procedure', label: '组合工序', value: `${composite.procedure.procedureId} · 第 ${composite.procedure.version} 版 · ${composite.procedure.digest}` }]),
      { key: 'review-run', label: '审阅记录', value: `${facts.label} · ${facts.reviewRunId} · ${facts.createdAt}` },
      { key: 'manuscript', label: '稿件 pin', value: `${facts.manuscript.revisionLabel} · ${facts.manuscript.revisionId} · 修订日志序号 ${facts.manuscript.journalSequence} · ${facts.manuscript.workingDigest}` },
      { key: 'task-input-revision', label: '任务输入修订版', value: `${facts.inputRevision.revisionLabel} · ${facts.inputRevision.revisionId}` },
      { key: 'scope', label: '审阅范围', value: scope.label },
      { key: 'configuration', label: '审阅配置', value: `${facts.configuration.schema} · 第 ${facts.configuration.version} 版 · ${facts.configuration.digest}` },
      ...categories.map((category) => ({
        key: `category:${category.categoryId}`,
        label: category.label,
        value: isLocal(category) ? `${category.procedure.title}（第 ${category.procedure.version} 版）· 本地确定性检查 → 派生报告 · ${local!.digest}` : category.task === null
          ? `${category.procedure.title}（第 ${category.procedure.version} 版）· 直接读取基线分析的线索，没有任务`
          : `${category.procedure.title}（第 ${category.procedure.version} 版）· 任务 ${category.task.taskIntentId} · ${category.task.modeLabel} · 计划版本 ${category.task.planVersion} · 计划权限边界 ${category.task.planEnvelopeDigest} · ${category.task.plan.routeLabel} · ${category.task.plan.providerStatusLabel} · ${category.task.plan.budgetCeilingLabel}`,
      })),
      ...(facts.authorizedAt === null ? [] : [{ key: 'authorization', label: '审阅授权', value: facts.authorizedAt }]),
    ],
    start,
    defaultRule: noDefaultRule(REVIEW_RUN_NO_RULE),
    runControl: null,
    redo: null,
    resend: null,
    unconfirmed: null,
    reprepare: null,
    ...(facts.state === 'plan-moved' ? { planMovedReason: reasons[0] ?? PLAN_MOVED_LABEL } : {}),
    clarifications: [],
    budgetStop: null,
  };
  return { ...built, estimate: reviewEstimate(facts, local !== undefined, ceilings.length > 0 && ceilings.some((entry) => entry !== 'unset'), webSearchLabels.length > 0) };
}

/** Name the fields the editor sees in the procedure editor, from the frozen content. */
function procedureInstructionSent(content: NonNullable<BaselineAnalysisProjection['planEnvelope']>['procedureContent']): string {
  const fields = [...(content?.editorInstruction === true ? ['编辑任务说明'] : []),
    ...(content?.exemptionRules === true ? ['豁免规则'] : [])];
  return fields.length === 0 ? '' : `，以及所选工序中的${fields.join('和')}`;
}

function tasksWithInstruction(facts: ReviewRunPlanFacts): string {
  return procedureInstructionSent({
    editorInstruction: facts.categories.some(category => category.task?.procedureContent?.editorInstruction === true),
    exemptionRules: facts.categories.some(category => category.task?.procedureContent?.exemptionRules === true),
  });
}

/** 预计 of a Review Run (Owner #1320): one request per part each model category reads and its cross-chapter step; the synthesis may add one. */
function reviewEstimate(facts: ReviewRunPlanFacts, localCheck: boolean, ceiling: boolean, webSearch: boolean): TaskEstimateProjection {
  const model = facts.categories.filter((category) => category.task !== null);
  if (model.length === 0) return taskEstimate({ parts: 0, fewestRequests: 0, local: localCheck ? 'local-check' : 'leads' });
  const parts = model.reduce((total, category) => total + category.task!.plan.recomputed, 0);
  const frozen = (category: (typeof model)[number]) => category.task!.components['execution-plan'] as
    { reducerStages?: ReadonlyArray<string>; editorEdits?: { disallowedAdaptations?: ReadonlyArray<string> } } | undefined;
  const crossChapter = model.filter((category) => category.task!.plan.recomputed > 0 && (frozen(category)?.reducerStages ?? []).includes('cross-chapter-consistency')).length;
  const retry = model.some((category) => !(frozen(category)?.editorEdits?.disallowedAdaptations ?? []).includes('safe-retry'));
  // The synthesis is sent only when the Run's findings span two parts or more (review-runs `#freezeSynthesisInput`): it may add one.
  return taskEstimate({ parts, fewestRequests: parts === 0 ? 0 : parts + crossChapter, ceiling,
    more: [...(retry ? ['retry' as const] : []), 'sampling', ...(facts.synthesis?.task == null ? [] : ['synthesis' as const]),
      ...(model.some((category) => category.categoryId === 'factual-review') ? ['tool-turns' as const] : []),
      ...(webSearch ? ['web-search' as const] : []), 'reflection'] });
}
