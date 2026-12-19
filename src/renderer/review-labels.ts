import { localDayTimeLabel } from '../shared/report-wording.js';
import { technicalLayerVisible, technicalWords } from './technical-layer.js';
import { serviceWords } from './service-wording.js';
import { reviewScopeLine } from './workbench/facts.js';
import { REVIEW_SYNTHESIS_PLAN_LINE } from '../shared/review-synthesis-wording.js';
import {
  MAX_REVIEW_FINDING_REASON_CHARACTERS,
  REVIEW_SCOPE_LABELS,
  type ReviewChapterOptionProjection,
  type ReviewCoverageRowProjection,
  type ReviewCoverageState,
  type ReviewFindingCountsProjection,
  type ReviewFindingProjection,
  type ReviewFindingSeverity,
  type ReviewFindingStatus,
  type ReviewRunCategoryProjection,
  type ReviewRunCategoryState,
  type ReviewRunState,
  type ReviewRunSummaryProjection,
  type ReviewScopeKind,
  type ReviewWorkspaceProjection,
} from '../shared/protocol.js';
import { chapterParagraph, reviewCountsLine, reviewDraftLabel, reviewWordingSource } from '../shared/report-wording.js';
import type { ReviewFindingWritten } from '../shared/protocol/review-runs.js';
import { withoutLocalRuleCounts } from '../shared/review-basis.js';
import { runningWork } from './running-work.js';
import { attemptStateLabel, elapsedLabel, runStepIsStale } from './plan-preview-labels.js';

// The 审阅报告's words have one owner, shared with the service's report writer (Issue #500, S64b part 2).
export {
  REVIEW_REPORT_HEADING,
  REVIEW_REPORT_NO_MUST_ITEMS,
  REVIEW_REPORT_OVERVIEW_COLUMNS,
  REVIEW_REPORT_STATISTICS_CHAPTER,
  REVIEW_REPORT_TOTAL,
  reviewCountsLine,
  reviewReportAppendixLine,
  reviewReportConfigurationLine,
  reviewReportExcludedLine,
  reviewReportFindingHeading,
  reviewReportFindingLines,
  reviewReportMustItemLine,
  reviewReportOmittedLine,
  reviewReportTotalsLine,
  reviewReportVersionLine,
} from '../shared/report-wording.js';

/**
 * Every word of the 审阅 destination (editor-surfaces §4, V2-UX-REV-001 to REV-013) that the service
 * projection does not already carry. The projection's own labels — a category's name, description and
 * basis, a state's label, a severity's and a status's label, a scope's label — are shown as they come;
 * these are the sentences around them. Where the specification or ②A fixes a wording, it is used
 * verbatim. Pure, so the unit suite pins every string byte for byte.
 */

// ---- the destination --------------------------------------------------------------------------------

export const REVIEW_SECTION_LABEL = '工作 · 审阅';
export const REVIEW_LEDE = '按类别审读稿件，发现会同步到原文。';
/** The editor toolbar's group (V2-UX-IA-006: 工作 · 稿件 / 审阅 / 评估 / 交付物) and its one entry today. */
export const REVIEW_WORK_GROUP_LABEL = '工作';
export const REVIEW_ENTRY_LABEL = '审阅';
export const REVIEW_CARD_HEADING = '审阅';
export const REVIEW_COVERAGE_HEADING = '审阅覆盖矩阵';
export const REVIEW_COVERAGE_NOTE = '每一类对照当前稿件：稿件改动后需要复审的类别会标出来，可以只审改动过的章。';
export const REVIEW_RUNS_HEADING = '审阅记录';
export const REVIEW_NO_RUNS = '还没有审阅记录。';
export const REVIEW_WORKSPACE_UNAVAILABLE = '无法读取这本书的审阅记录。';
/** A refused read of a workspace already on screen (Issue #1592): what is shown is the last one read. */
export const reviewReadFailedLine = (reason: string): string => `${reason}下面是上次读到的审阅，可能已经过时。`;
/** A report list or the local check's 未生成批注 read only in part (Issue #1592), beside 「已显示 N / M 条。」. */
export const REVIEW_STATISTICS_TOTALS_WHOLE = '合计计入全部章节。';
export const REVIEW_PART_MORE = '显示更多';
export const reviewPartMoreName = (part: string): string => `显示更多${part}`;
/** The list changed between two pages, so it was read again from its first page; said once that read is on screen. */
export const REVIEW_PART_REREAD = '审阅结果已变化，已重新读取，从第一页显示。';
export const REVIEW_PAGE_FAILED = '无法读取更多审阅内容，请稍后再试。';
/** A first read of 审阅 that was refused offers to ask again. */
export const REVIEW_REREAD = '重新读取';

/** The persistent actions of the destination, in the order it builds them (V2-UX-LAYER-005). */
export const REVIEW_DESTINATION_ACTIONS = ['打开稿件', '工作概览'] as const;

/**
 * The label of every `data-review-action` the destination carries. `generate-report` reads `生成报告`
 * before the first version and `生成新版本` after it (`reviewGenerateReportLabel`).
 */
export const REVIEW_ACTION_LABELS = {
  'trial-apply': '接受并应用',
  'trial-cancel': '取消',
  'new-review': '新建审阅',
  'new-local-check': '本地文字检查',
  'open-search-settings': '设置联网检索',
  'rereview-changed': '只审改动过的章',
  'open-run': '查看这次审阅',
  'open-earlier': '查看那次审阅',
  // 开始审阅 (ADR 0096 §3): the sheet's one explicit action; 先看计划 opens the plan first.
  start: '开始审阅',
  prepare: '先看计划',
  'quick-start': '快速开始',
  'close-sheet': '取消',
  revise: '返回修改',
  continue: '继续审阅',
  'go-to-text': '回到原文',
  'accept-apply': '接受并应用',
  reject: '拒绝',
  'mark-handled': '标记为已处理',
  'convert-to-suggestion': '转为修改建议',
  'convert-confirm': '转为修改建议',
  'convert-cancel': '取消',
  'ignore-now': '忽略',
  'keep-usage': '保留用法',
  ignore: '忽略并备注…',
  'ignore-confirm': '确认忽略',
  'ignore-cancel': '取消',
  'batch-prepare': '接受并应用全部',
  'batch-confirm': '确认应用',
  'batch-cancel': '取消',
  'batch-reprepare': '另做一份预览',
  'batch-undo': '撤销本批应用',
  'all-categories': '全部类别',
  'export-version': '导出报告',
  'more-findings': '显示更多发现',
  'generate-report': '生成报告',
  /** 生成统合总结 (Issue #1506): the summary alone for a settled Run whose summary is absent. */
  'generate-synthesis': '生成统合总结',
  export: '导出',
  'open-manuscript': '打开稿件',
  'open-review': '打开审阅',
  /**
   * S72 D4: a prepared Run's plan opens in the Task Drawer. Since S74a (A5) the Run's one approval is the
   * drawer bar's 开始任务, so a prepared Run's entry reads `查看计划并开始` (TASK_PLAN_OPEN_START).
   */
  'view-plan': '查看计划',
  // A Run a Series Retrieval Exclusion stopped (Issue #64, S29b; SER-024): exactly these two ways on, never 继续审阅.
  'scope-redo': '修改计划并重新授权',
  'scope-cancel': '取消任务',
  // A Run whose 本社审阅偏好 version read a material later 停止今后使用 (Issue #912; LAUD-007, LAUD-008): the way on without it.
  'influence-redo': '重新执行（不含该影响）',
  'influence-lineage': '查看来源与用途…',
  'scope-cancel-confirm': '确认取消任务',
  'scope-cancel-keep': '不取消',
  /** 将以上工序保存为可复用工序 (Issue #65, S30; ADR 0087 §2). */
  capture: '将以上工序保存为可复用工序',
} as const;
export type ReviewAction = keyof typeof REVIEW_ACTION_LABELS;

export function reviewGenerateReportLabel(latestVersion: number | null): string {
  return latestVersion === null ? REVIEW_ACTION_LABELS['generate-report'] : '生成新版本';
}

/** A Book's primary Manuscript as the card names it; the review always reads the manuscript as it stands. */
export function reviewManuscriptLine(manuscript: ReviewWorkspaceProjection['manuscript']): string {
  return manuscript === null
    ? '这本书还没有稿件；导入稿件后才能审阅。'
    : technicalWords(`当前稿件：修订版 ${manuscript.revisionLabel} · ${manuscript.totalBlocks} 个段落`, `当前稿件 · ${manuscript.totalBlocks} 个段落`);
}

// ---- state pills: text and shape, never colour alone (editor-surfaces §0.3) ----------------------------

/** The four tones of §0.3's state pill — 好 / 注意 / 阻塞 / 进行中 — and a neutral one for what has not begun. */
export type ReviewPillTone = 'warn' | 'good' | 'attention' | 'blocked' | 'progress' | 'neutral';
/** The shape each pill draws beside its words, so the pill still reads without colour and in forced colours. */
export type ReviewPillShape = 'circle' | 'ring' | 'half' | 'triangle' | 'square' | 'diamond' | 'check' | 'dash';
export interface ReviewPill {
  readonly tone: ReviewPillTone;
  readonly shape: ReviewPillShape;
}

export const REVIEW_COVERAGE_PILLS: Readonly<Record<ReviewCoverageState, ReviewPill>> = {
  never: { tone: 'neutral', shape: 'ring' },
  current: { tone: 'good', shape: 'circle' },
  'needs-review': { tone: 'attention', shape: 'triangle' },
  unavailable: { tone: 'neutral', shape: 'dash' },
};

export const REVIEW_RUN_STATE_PILLS: Readonly<Record<ReviewRunState, ReviewPill>> = {
  prepared: { tone: 'neutral', shape: 'ring' },
  running: { tone: 'progress', shape: 'half' },
  settled: { tone: 'good', shape: 'circle' },
  partial: { tone: 'attention', shape: 'triangle' },
  failed: { tone: 'blocked', shape: 'square' },
  // 书系检索范围已变化 · 需要重新确认计划 (Issue #64, S29b): the editor's decision, as 需要重新确认计划 is everywhere — never the
  // square of a failure; and a Run the editor then cancelled keeps the dash of every 已取消.
  'scope-changed': { tone: 'attention', shape: 'triangle' },
  cancelled: { tone: 'neutral', shape: 'dash' },
  // 联网后开始任务 (Issue #760, S74c): waiting reads as a waiting baseline Run does — nothing begun — and a plan that moved
  // meanwhile is the editor's decision, as 需要重新确认计划 is everywhere.
  waiting: { tone: 'neutral', shape: 'ring' },
  'plan-moved': { tone: 'attention', shape: 'triangle' },
};

export const REVIEW_CATEGORY_STATE_PILLS: Readonly<Record<ReviewRunCategoryState, ReviewPill>> = {
  prepared: { tone: 'neutral', shape: 'ring' },
  waiting: { tone: 'neutral', shape: 'ring' },
  running: { tone: 'progress', shape: 'half' },
  settled: { tone: 'good', shape: 'circle' },
  failed: { tone: 'blocked', shape: 'square' },
  interrupted: { tone: 'attention', shape: 'triangle' },
  refused: { tone: 'blocked', shape: 'square' },
};

/** V2-UX-REV-004's severities: each its own shape, so 必须处理 never reads as 提示 without colour. */
export const REVIEW_SEVERITY_PILLS: Readonly<Record<ReviewFindingSeverity, ReviewPill>> = {
  must: { tone: 'blocked', shape: 'diamond' },
  should: { tone: 'attention', shape: 'triangle' },
  note: { tone: 'neutral', shape: 'circle' },
};

/** V2-UX-REV-004's statuses, drawn apart from the severities beside them. */
export const REVIEW_STATUS_PILLS: Readonly<Record<ReviewFindingStatus, ReviewPill>> = {
  pending: { tone: 'progress', shape: 'ring' },
  handled: { tone: 'good', shape: 'check' },
  ignored: { tone: 'neutral', shape: 'dash' },
};

// ---- the coverage matrix and the 审阅记录 -----------------------------------------------------------

export function reviewCoverageLastReview(row: Pick<ReviewCoverageRowProjection, 'lastRunOrdinal' | 'lastReviewedRevisionLabel'>): string {
  // 已审阅 N 次 is the latest Run's ordinal, not a count (Issue #1524 6.4): the ordinary mode says so truthfully.
  return row.lastRunOrdinal === null ? '—' : technicalWords(`第 ${row.lastRunOrdinal} 次 · 读的是 ${row.lastReviewedRevisionLabel ?? '—'}`, `最近：第 ${row.lastRunOrdinal} 次审阅`);
}

export function reviewCoverageChanges(row: Pick<ReviewCoverageRowProjection, 'changedBlocks'>): string {
  if (row.changedBlocks === null) return '—';
  return row.changedBlocks === 0 ? '没有改动' : `改动了 ${row.changedBlocks} 个段落`;
}

/**
 * What could not be checked for 只审改动过的章, beside it in the review sheet (Issue #716): the note the coverage row of each
 * chosen category carries — an earlier review record the walk for unread changes could not read, or a walk that looked
 * back only as far as its bound — each named by its category. Empty when none of them carries one.
 */
export function reviewChangedScopeNotes(
  coverage: ReadonlyArray<Pick<ReviewCoverageRowProjection, 'categoryId' | 'label' | 'state' | 'unavailableReason'>>,
  chosen: ReadonlySet<string>,
): string[] {
  return coverage
    .filter((row) => chosen.has(row.categoryId) && row.state !== 'unavailable' && row.unavailableReason !== null)
    .map((row) => `${row.label}：${serviceWords(row.unavailableReason)}`);
}

/** One entry of the 审阅记录: `第 N 次 · 类别 · 范围 · 状态`, newest first. */
export function reviewRunLine(summary: Pick<ReviewRunSummaryProjection, 'label' | 'categoryLabels' | 'scopeLabel' | 'stateLabel'>): string {
  return `${summary.label} · ${summary.categoryLabels.join('、')} · ${summary.scopeLabel.replaceAll('内容块', '段落')} · ${serviceWords(summary.stateLabel)}`;
}

export function reviewRunReportLine(reportVersion: number | null): string {
  return reportVersion === null ? '尚未生成报告' : `报告${technicalWords(`第 ${reportVersion} 版`, '已生成')}`;
}

export function reviewRunsTruncatedLine(listed: number): string {
  return `只列出最近 ${listed} 次审阅。`;
}

// ---- 新建审阅 --------------------------------------------------------------------------------------

export const REVIEW_SHEET_TITLE = '新建审阅';
export const REVIEW_SHEET_NOTE = '选择审阅类别后即可开始，默认检查全书。';
export const REVIEW_CATEGORY_LEGEND = '审阅类别 · 可多选';
/** 本地文字检查 is a switch at the top of the form (0.7.4, I-2), not a category row. */
export const REVIEW_LOCAL_SWITCH_NAME = '本地文字检查';
export const REVIEW_LOCAL_SWITCH_SENTENCE = '单独在本机检查标点、规范字形与异形词。';
export const REVIEW_LOCAL_ONLY_LINE = '本次只做本地文字检查；关闭后恢复已选的审阅类别。';
export const REVIEW_NEEDS_MANUSCRIPT = '导入稿件后即可检查。';
export const REVIEW_LEVEL_LEGEND = '核查力度';
export const REVIEW_SCOPE_LEGEND = '审阅范围';
export const REVIEW_CHAPTER_FROM = '从';
export const REVIEW_CHAPTER_TO = '到';
export const REVIEW_CHAPTER_PLACEHOLDER = '请选择';
/** ②A's exact reason (editor-surfaces §6, B11): the quick start waits for a Default Execution Rule (S75). */
export const REVIEW_QUICK_START_REASON = '快速开始先准备所选类别的计划；只有匹配这本书的默认执行规则才会开始，否则先看计划。';
export const REVIEW_CONSEQUENCE_TERMS = ['会读取', '会发送', '不会做', '费用'] as const;
/** §10's target words for what a Task never does, the editor's half; the technical half is the plan's. */
export const REVIEW_NOT_DO = '不会直接修改稿件；不读范围外正文；不导出或发布；不存里程碑。';
/** Owner #1320 disposition: unit counts × one call, plus cross-chapter synthesis; no price source. */
export function estimateReviewCalls(category: { modelFree: boolean; crossChapter?: boolean; changedUnits?: number },
  scope: ReviewScopeKind | null, counts: ReviewWorkspaceProjection['scopeUnitCounts'],
  range: { startPosition: number; endPosition: number } | null): number | null {
  if (category.modelFree) return 0;
  if (scope === null) return null;
  const units = scope === 'selection' ? 1 : scope === 'changed' ? category.changedUnits ?? null
    : scope === 'whole' ? counts?.whole ?? null
      : range === null || range.startPosition > range.endPosition ? null
        : counts?.units.filter((unit) => unit.endPosition >= range.startPosition && unit.startPosition <= range.endPosition).length ?? null;
  return units === null ? null : units === 0 ? 0 : units + (category.crossChapter ? 1 : 0);
}

export function reviewConsequenceEstimate(selected: ReadonlyArray<{ label: string; modelFree: boolean; crossChapter?: boolean; changedUnits?: number }>,
  scope: ReviewScopeKind | null, workspace: Pick<ReviewWorkspaceProjection, 'manuscript' | 'scopeUnitCounts'>,
  chapters: { from: ReviewChapterOptionProjection | null; to: ReviewChapterOptionProjection | null }): { read: string; send: string; notDo: string; cost: string } {
  const range = chapters.from === null || chapters.to === null ? null : { startPosition: chapters.from.position, endPosition: chapters.to.endPosition };
  const calls = selected.map((entry) => estimateReviewCalls(entry, scope, workspace.scopeUnitCounts, range));
  const synthesis = (scope === 'whole' || scope === 'chapters') && selected.some(entry => !entry.modelFree && (estimateReviewCalls({ ...entry, crossChapter: false }, scope, workspace.scopeUnitCounts, range) ?? 0) > 1);
  const scopeName = scope === null ? '所选范围' : REVIEW_SCOPE_LABELS[scope];
  return { read: selected.length === 0 ? '选好类别后显示' : reviewReadConsequence(scope, workspace.manuscript, chapters),
    send: selected.length === 0 ? '选好类别后显示' : selected.every((entry) => entry.modelFree) ? '只在本机读取，不发送任何内容。'
      : reviewSendConsequence(selected, synthesis).replace('所读范围内的稿件正文', `${scopeName}的正文`),
    notDo: REVIEW_NOT_DO,
    cost: selected.length === 0 ? '选好类别后显示' : calls.some((count) => count === null) ? '选好范围后显示调用估计'
      : `约 ${calls.reduce<number>((sum, count) => sum + (count ?? 0), synthesis ? 1 : 0)} 次模型调用` };
}
export const REVIEW_PICK_CATEGORY = '请至少选择一个审阅类别。';
export const REVIEW_PICK_SCOPE = '请选择审阅范围。';
export const REVIEW_PICK_CHAPTERS = '请选择起止的章。';
export const REVIEW_CHAPTERS_REVERSED = '结束的章不能在开始的章之前。';

export function reviewChapterOptionLabel(chapter: Pick<ReviewChapterOptionProjection, 'title' | 'position' | 'endPosition'>): string {
  return `${chapter.title}（段落 ${chapter.position}–${chapter.endPosition}）`;
}

/** 会读取: what the chosen scope reads, in the manuscript's own terms, before any plan exists. */
export function reviewReadConsequence(
  scope: ReviewScopeKind | null,
  manuscript: ReviewWorkspaceProjection['manuscript'],
  chapters: { from: ReviewChapterOptionProjection | null; to: ReviewChapterOptionProjection | null },
): string {
  switch (scope) {
    case null:
      return '选好范围后显示';
    case 'whole':
      return manuscript === null ? '这本书还没有稿件。' : technicalWords(`当前稿件（修订版 ${manuscript.revisionLabel}）的全部 ${manuscript.totalBlocks} 个段落`, `当前稿件的全部 ${manuscript.totalBlocks} 个段落`);
    case 'chapters':
      return chapters.from === null || chapters.to === null
        ? '选好起止的章后显示'
        : technicalWords(`所选各章：从「${chapters.from.title}」到「${chapters.to.title}」（段落 ${chapters.from.position}–${chapters.to.endPosition}）`, `所选各章：从「${chapters.from.title}」到「${chapters.to.title}」 · 第 ${chapters.from.position}–${chapters.to.endPosition} 段`);
    case 'changed':
      return '每一类上次审阅之后改动过的章；没有审阅过的类别不能这样审';
    case 'selection':
      return '稿件里选中的文字';
  }
}

/**
 * 会发送: the Outbound Data Category at full rank (V2-UX-LAYER-002). The leads read the baseline analysis
 * only; every other category sends what it reads with its own guideline clauses.
 */
export function reviewSendConsequence(selected: ReadonlyArray<{ readonly label: string; readonly modelFree: boolean }>, synthesis = false): string {
  if (selected.length === 0) return '选好类别后显示';
  if (selected.every((category) => category.modelFree)) return '只读基线分析的线索，不发送任何内容。';
  const free = selected.filter((category) => category.modelFree).map((category) => `「${category.label}」`);
  const sent = '所读范围内的稿件正文和所选类别的规范条款，发往为审阅配置的模型服务';
  return (free.length === 0 ? `${sent}。` : `${sent}；${free.join('、')}只读基线分析的线索，不发送。`) + (synthesis ? serviceWords(REVIEW_SYNTHESIS_PLAN_LINE) : '');
}

// ---- the plan ---------------------------------------------------------------------------------------

/**
 * A prepared Run's plan on the destination is one line and 查看计划并开始 (S72 D4, S74a A5): every category's
 * plan — what it reads, reuses and sends, its route and its ceiling — reads in the Task Drawer, and its bar
 * carries AUTH-003's statement beside the Run's one approval.
 */
export const REVIEW_PLAN_HEADING = '审阅计划';

export function reviewPlanCategoriesLine(categories: number): string {
  return technicalWords(`${categories} 个类别，授权一次后逐类审阅`, `${categories} 个类别，开始后逐类审阅`);
}

// ---- what 跨交付物一致性 compared (Issue #1938) -------------------------------------------------------

type DeliverableCoverage = NonNullable<ReviewRunCategoryProjection['deliverableCoverage']>;
type DeliverablePlace = DeliverableCoverage['documents'][number]['missing'][number];

/** A settled comparison that did not cover everything never wears the finished pill. */
export function reviewCategoryPill(category: Pick<ReviewRunCategoryProjection, 'state' | 'deliverableCoverage'>): ReviewPill {
  return category.state === 'settled' && category.deliverableCoverage?.complete === false ? REVIEW_CATEGORY_STATE_PILLS.interrupted : REVIEW_CATEGORY_STATE_PILLS[category.state];
}

/** The places that share a reason, on one line: a long document can have many. */
function placesByReason(places: ReadonlyArray<DeliverablePlace>): string[] {
  const named = new Map<string, string[]>();
  for (const { from, to, reason } of places) named.set(reason, [...named.get(reason) ?? [], to === null ? `第 ${from} 段起` : from === to ? `第 ${from} 段` : `第 ${from}–${to} 段`]);
  return [...named].map(([reason, words]) => `${words.join('、')}（${serviceWords(reason)}）`);
}

/** One line of the comparison's extent; `open` is one that asks something of the editor. */
export interface DeliverableCoverageLine { readonly text: string; readonly open: boolean }
export interface DeliverableCoverageView {
  /** What the editor can do about what is missing: the first thing to read. */
  readonly lead: string | null;
  readonly lines: ReadonlyArray<DeliverableCoverageLine>;
  /** Everything a long list holds beyond what is read at once, each under its own count. */
  readonly folds: ReadonlyArray<{ readonly summary: string; readonly lines: ReadonlyArray<string> }>;
}
/** The documents, and the names in one line, shown before the rest folds. */
const COVERAGE_SHOWN = 5;

/** How much of each deliverable was compared: what is missing first, whole ones under their count once the list grows long. */
export function deliverableCoverageView(coverage: DeliverableCoverage): DeliverableCoverageView {
  const titles = (entries: ReadonlyArray<{ readonly title: string }>): string => entries.map((entry) => `《${entry.title}》`).join('');
  const rows = coverage.documents.map((document) => {
    const read = document.sections === null ? (document.missing.length === 0 ? '全文已比对' : '只比对了开头一部分')
      : !coverage.ended ? `全文共 ${document.sections} 节，都会参加比对` : `共 ${document.sections} 节，已比对 ${document.comparedSections} 节`;
    return { open: coverage.ended && document.missing.length + document.unreadable.length > 0, sections: document.sections ?? 0,
      text: [`${document.typeLabel}《${document.title}》${document.versionLabel}：${read}`, ...placesByReason(document.missing).map((places) => `没有比对${places}`),
        ...placesByReason(document.unreadable).map((places) => `无法读取${places}`)].join('；') };
  });
  const missing = rows.filter((row) => row.open), whole = rows.filter((row) => !row.open), line = ({ text, open }: DeliverableCoverageLine): DeliverableCoverageLine => ({ text, open });
  const folded = rows.length > COVERAGE_SHOWN;
  const picked = coverage.documents.filter((document) => document.picked);
  const leftOut = new Map<string, Array<{ readonly title: string }>>();
  for (const entry of coverage.leftOut) leftOut.set(entry.reason, [...leftOut.get(entry.reason) ?? [], entry]);
  const apart = [...leftOut].map(([reason, entries]) => ({ entries, words: serviceWords(reason) }));
  return {
    lead: coverage.next,
    lines: [
      ...missing.slice(0, folded ? COVERAGE_SHOWN : undefined).map(line), ...(folded ? [] : whole).map(line),
      // 「已比对 N/N 节」 alone would read as every paragraph held against the whole book.
      ...(picked.length === 0 ? [] : [{ open: false, text: `${picked.length > 3 ? `有 ${picked.length} 份` : titles(picked)}篇幅较长，按共有的人名、时间、数字和说法挑段对照，换了说法的矛盾可能漏掉。` }]),
      ...(coverage.openParts === 0 ? [] : [{ text: `稿件还有 ${coverage.openParts} 处没有完成比对`, open: true }]),
      ...apart.map(({ entries, words }) => ({ open: false, text: `没有参与：${titles(entries.slice(0, COVERAGE_SHOWN))}${entries.length > COVERAGE_SHOWN ? `等 ${entries.length} 份` : ''}（${words}）` })),
    ],
    folds: [
      ...(folded && missing.length > COVERAGE_SHOWN ? [{ summary: `另有 ${missing.length - COVERAGE_SHOWN} 份没有比完`, lines: missing.slice(COVERAGE_SHOWN).map((row) => row.text) }] : []),
      ...(folded && whole.length > 0 ? [{ summary: coverage.ended ? `全文都已比对的 ${whole.length} 份，共 ${whole.reduce((sum, row) => sum + row.sections, 0)} 节` : `参加比对的 ${whole.length} 份`, lines: whole.map((row) => row.text) }] : []),
      ...apart.filter(({ entries }) => entries.length > COVERAGE_SHOWN).map(({ entries, words }) => ({ summary: `没有参与的 ${entries.length} 份（${words}）`, lines: entries.map((entry) => `《${entry.title}》`) })),
    ],
  };
}

// ---- running ----------------------------------------------------------------------------------------

export const REVIEW_PROGRESS_HEADING = '各类别进度';
export const REVIEW_CONTINUE_NOTE = '这次审阅中途停止了；继续审阅会从没有完成的类别接着审，已完成的类别不再重复。';

/** The step a category's Run is in (V2-UX-LIVE-001), in 审阅's words. */
export const REVIEW_STAGE_LABELS: Readonly<Record<'units' | 'cross-unit-reduction' | 'assurance-sampling' | 'run-report-reflection', string>> = {
  get units() { return technicalWords('正在逐个阅读范围审阅', '正在审阅'); },
  get 'cross-unit-reduction'() { return technicalWords('正在跨范围比对', '正在前后比对'); },
  'assurance-sampling': '正在抽样复核',
  'run-report-reflection': '发现已保存，正在写运行报告',
};

/**
 * One category's progress line: while its Run executes, the measured facts (units settled of the total,
 * the unit in flight and for how long, the attempt, the model turns) and nothing estimated; once it has
 * settled, what it found; otherwise its state's own detail. `now` is the reader's clock, for the elapsed time.
 */
export function reviewCategoryProgressLine(category: Pick<ReviewRunCategoryProjection, 'state' | 'stateLabel' | 'detail' | 'progress' | 'findingsCount' | 'excludedCount'>, now: number): string {
  // The category's state and detail are the service's, recorded with the Run; they read in the table's words here (Issue #1531).
  return serviceWords(reviewCategoryProgressWords(category, now));
}

function reviewCategoryProgressWords(category: Pick<ReviewRunCategoryProjection, 'state' | 'stateLabel' | 'detail' | 'progress' | 'findingsCount' | 'excludedCount'>, now: number): string {
  const facts = category.progress;
  if (category.state === 'running' && facts !== null) {
    const elapsedMs = facts.currentUnitStartedAt === null ? null : now - Date.parse(facts.currentUnitStartedAt);
    const stale = elapsedMs !== null && runStepIsStale(elapsedMs, facts.longestSettledUnitMs);
    // Ordinary mode: the overall progress, not the ranges, attempts and model turns (Issue #1431 item 51).
    const reading = !technicalLayerVisible ? [
      REVIEW_STAGE_LABELS[facts.stage],
      facts.completedRequests === undefined ? `已完成约 ${facts.unitsTotal === 0 ? 0 : Math.floor((facts.unitsSettled / facts.unitsTotal) * 100)}%` : runningWork(facts).text,
      ...(elapsedMs === null ? [] : [`本步已用时 ${elapsedLabel(elapsedMs)}`]),
    ].join(' · ') : [
      REVIEW_STAGE_LABELS[facts.stage],
      technicalWords(`已读完 ${facts.unitsSettled} / ${facts.unitsTotal} 个阅读范围`),
      ...(facts.currentUnitOrdinal === null ? [] : [`正在读第 ${facts.currentUnitOrdinal} 个`]),
      ...(elapsedMs === null ? [] : [`本步已用时 ${elapsedLabel(elapsedMs)}`]),
      ...(facts.attemptState === null ? [] : [attemptStateLabel(facts.attemptState)]),
      `已完成模型回合 ${facts.completedAttempts} 次`,
    ].join(' · ');
    return stale ? `本步骤用时已超过通常水平。${reading}` : reading;
  }
  switch (category.state) {
    case 'running':
      return '正在审阅这一类';
    case 'settled': {
      if (category.findingsCount === 0 && category.detail === null) return category.excludedCount === 0
        ? '本次没有新发现' : `本次没有新发现；另有 ${category.excludedCount} 条无法在稿件上定位`;
      const findings = category.excludedCount === 0
        ? `${category.findingsCount} 条发现，已标在稿件上`
        : `${category.findingsCount} 条发现，已标在稿件上；另有 ${category.excludedCount} 条无法在稿件上定位，没有列为发现`;
      return category.detail ?? findings;
    }
    case 'waiting':
      return category.detail ?? '排在前面的类别完成后开始';
    case 'prepared':
      return technicalWords('计划已冻结，等你授权', '审阅已准备好');
    default:
      return category.detail ?? category.stateLabel;
  }
}

/** What the live region says while a Run is under way: which category, and how far. */
export function reviewLiveLine(runLabel: string, category: Pick<ReviewRunCategoryProjection, 'label' | 'stateLabel' | 'progress'> | null): string {
  if (category === null) return `${runLabel}审阅`;
  const facts = category.progress;
  return facts === null
    ? `${runLabel}审阅 · ${category.label} · ${serviceWords(category.stateLabel)}`
    : `${runLabel}审阅 · ${category.label} · ${technicalWords(technicalWords(`已读完 ${facts.unitsSettled} / ${facts.unitsTotal} 个阅读范围`),
      `已完成约 ${facts.unitsTotal === 0 ? 0 : Math.floor((facts.unitsSettled / facts.unitsTotal) * 100)}%`)}`;
}

// ---- results ----------------------------------------------------------------------------------------

export const REVIEW_RESULTS_HEADING = '发现';
export const REVIEW_FILTER_LABELS = { category: '类别', severity: '严重度', status: '状态', chapter: '章' } as const;
export const REVIEW_FILTER_ALL = '全部';
export const REVIEW_FILTER_NOTE = '筛选只改变这里显示哪些发现，不改变发现本身。';
export const REVIEW_NO_FINDINGS = '这次审阅还没有发现。';
/** Nothing stands on the manuscript, and a stopped check did find something: never said to have found nothing. */
export function reviewNoFindingsLine(run: { readonly categories: ReadonlyArray<Pick<ReviewRunCategoryProjection, 'unplacedFindings' | 'earlierFindings'>> }): string {
  const found = run.categories.reduce((sum, category) => sum + (category.unplacedFindings ?? 0), 0);
  if (found === 0 && run.categories.some((category) => category.earlierFindings !== undefined)) return '这次没有新的发现。';
  return found === 0 ? REVIEW_NO_FINDINGS : `已找到 ${found} 条发现，还没有放到稿件上。`;
}
export const REVIEW_NO_FILTERED_FINDINGS = '没有符合筛选的发现。';
/** V2-UX-REV-003: categories 5 and 6 mark only this, never a compliance, plagiarism or policy verdict. */
export const REVIEW_RISK_POINT = '需人工复核的风险点';
export const REVIEW_ANCHOR_CHANGED = '原文已变，未能在稿件上标出';
/** Said when a manuscript action is refused for want of the window's manuscript capability. */
export const REVIEW_CAPABILITY_REASON = '请先打开稿件再处理这条发现。';
export const REVIEW_BLOCK_GONE = '这段文字所在的段落已不在当前稿件中。';
export const REVIEW_CANNOT_APPLY = '原文已变，无法应用这条修改建议。';
export const REVIEW_CANNOT_CONVERT = '原文已变，无法在这段文字上转换。';

/** 共 N 条 (Issue #1524 6.1): the total announced in the findings heading; visible totals live in the filter pills. */
export function reviewTotalLine(counts: ReviewFindingCountsProjection): string {
  return `共 ${counts.pending + counts.handled + counts.ignored} 条`;
}

export function reviewFilteredLine(total: number): string {
  return `符合筛选的有 ${total} 条。`;
}

export function reviewShownLine(shown: number, total: number): string {
  return `已显示 ${shown} / ${total} 条。`;
}

export function reviewGroupCountLine(shown: number, total: number): string {
  // 本类 N 条 ignored the filter and paging (Issue #1524 6.4): when fewer than the category's total are on show, say how many.
  return shown === total ? `本类 ${total} 条` : `显示 ${shown} / ${total} 条`;
}

/** Where a finding stands in the manuscript now: its chapter and block, or that its block is gone. */
export function reviewFindingLocation(
  finding: Pick<ReviewFindingProjection, 'chapterTitle' | 'blockPosition'> & { chapterBlockId?: string | null },
  chapters?: readonly ReviewChapterOptionProjection[],
): string {
  if (finding.blockPosition === null) return '所在的段落已不在当前稿件中';
  if (finding.chapterBlockId === null && chapters !== undefined) {
    return chapterParagraph(chapters.length === 0 ? '全书' : '章节之外', finding.blockPosition);
  }
  const heading = chapters?.find(chapter => chapter.blockId === finding.chapterBlockId);
  return finding.chapterTitle && heading !== undefined
    ? chapterParagraph(finding.chapterTitle, Math.max(1, finding.blockPosition - heading.position)) : `段落 ${finding.blockPosition}`;
}

export function reviewQuote(quote: string): string {
  return `「${quote}」`;
}

/** What AI7 wanted at a place settled with the author: read before deciding whether to reopen it (Issue #1935). */
export function reviewWithheldLine(replacement: string): string {
  return replacement === '' ? '没有写入：AI7 原来想删去这几个字。' : `没有写入：AI7 原来想改为「${replacement}」。`;
}

/** What a 修改建议 proposes in place of its quotation; an empty replacement proposes deleting it. */
export function reviewReplacementLine(replacement: string): string {
  return replacement.length === 0 ? '建议删去这段文字' : `改为「${replacement}」`;
}

/** What the editor's decision put there instead, said first on the card; the suggestion it replaced follows as history. */
export function reviewWrittenLine(written: ReviewFindingWritten, applied: boolean): string {
  if (written.text === '') return applied ? '已从稿件删去这段文字' : '已决定删去这段文字';
  return `${applied ? '已改为' : '已决定改为'}「${written.text}」`;
}
export function reviewWrittenSourceLine(written: ReviewFindingWritten, suggested: string | null): string {
  return `${reviewWordingSource(written)}${suggested === null ? '' : suggested === '' ? ' · AI7 原来建议删去这段文字' : ` · AI7 原来建议改为「${suggested}」`}`;
}

/** A cited deliverable is recorded with its exact document and version; the editor reads its title, its version and the paragraph. */
export function withoutDocumentIdentities(title: string): string {
  return title.replace(/^交付物（只读） · /u, '交付物 · ').replace(/ · 文档 [0-9a-f-]{36} · 修订 [0-9a-f-]{36}( · 第 \d+ 段)（只读）(?: · deliverable\/[\w./-]+)?$/u, '$1');
}

/** One earlier review whose findings still wait, across the checks that kept them; its own button opens it. */
export function earlierFindings(run: { readonly categories: ReadonlyArray<Pick<ReviewRunCategoryProjection, 'earlierFindings'>> }): Array<{ reviewRunId: string; line: string; open: string }> {
  const runs = new Map<string, { ordinal: number; pending: number }>();
  for (const entry of run.categories.flatMap((category) => category.earlierFindings ?? [])) runs.set(entry.reviewRunId, { ordinal: entry.ordinal, pending: entry.pending + (runs.get(entry.reviewRunId)?.pending ?? 0) });
  return [...runs].sort(([, left], [, right]) => right.ordinal - left.ordinal).map(([reviewRunId, { ordinal, pending }]) => ({ reviewRunId, line: `第 ${ordinal} 次审阅找到的 ${pending} 条仍待处理。`, open: `查看第 ${ordinal} 次审阅` }));
}

export function reviewClauseLine(clause: { documentTitle: string; clauseId: string; text: string }): string {
  if (clause.clauseId.startsWith('deliverable/')) return `${technicalWords('比对来源（只读）', '比对来源')}：${technicalWords(clause.documentTitle, withoutDocumentIdentities(clause.documentTitle))}：${clause.text}`;
  return `依据：${technicalWords(`条款 ${clause.clauseId} · `)}${clause.documentTitle}：${clause.text}`;
}

export function reviewIgnoreReasonLine(reason: string): string {
  return `忽略的原因：${reason}`;
}

// ---- a finding's own actions ------------------------------------------------------------------------

export const REVIEW_IGNORE_LABEL = `忽略原因 · 必填，最多 ${MAX_REVIEW_FINDING_REASON_CHARACTERS} 字`;
export const REVIEW_IGNORE_NOTE = '忽略后，这条发现在稿件上的标记会移开；原因会记下来，用于改进审阅。';
export const REVIEW_IGNORE_REQUIRED = '忽略一条发现需要说明原因。';
export const REVIEW_CONVERT_TO = '改为';
export const REVIEW_CONVERT_TO_HINT = '留空表示删去这段文字。';
export const REVIEW_CONVERT_RATIONALE = '修改理由 · 可选';
export const REVIEW_CONVERT_NOTE = '转为修改建议后，这条批注记为已处理；稿件本身不变，修改建议仍要你接受才会写入。';

/**
 * 忽略并说明's reason as the service will read it (V2-UX-REV-004): trimmed, not blank, and at most 500
 * characters. The surface says so before sending, so a frame never carries a reason the service refuses.
 */
export function reviewIgnoreReasonProblem(reason: string): string | null {
  const trimmed = reason.trim();
  if (trimmed.length === 0) return REVIEW_IGNORE_REQUIRED;
  if ([...trimmed].length > MAX_REVIEW_FINDING_REASON_CHARACTERS) return `原因不能超过 ${MAX_REVIEW_FINDING_REASON_CHARACTERS} 个字。`;
  return null;
}

export function reviewIgnoreReasonCount(reason: string): string {
  return `${[...reason.trim()].length} / ${MAX_REVIEW_FINDING_REASON_CHARACTERS} 字`;
}

// ---- the batch confirmation strip (V2-UX-REV-006, PDEC-012, EAPP-003) -----------------------------------

export const REVIEW_BATCH_ALL_OR_NONE = '确认后一次写入：全部写入，或一条也不写。';
export const REVIEW_BATCH_NOTHING = '没有可以一起应用的修改建议：本类待处理、原文未变的修改建议已经都处理过了。';
export const REVIEW_BATCH_SETTLED = '没有写入：其中有和作者谈定的地方。请另做一份预览：它们会跳过，只应用其余的。';
export const REVIEW_BATCH_REFUSED = '稿件没有改动。请另做一份预览：原文已变的修改建议不会再列入。';

/**
 * The write scope stated before 确认应用, exactly as the strip will send it: one whole sentence. 批量采纳机械修正's strip (ADR 0106 §7)
 * says in it how many of its suggestions rest on a table of each strength, by the strength's label.
 */
export function reviewBatchScopeLine(count: number, strengths: ReadonlyArray<{ readonly label: string; readonly count: number }> = []): string {
  const among = strengths.length === 0 ? '' : `，其中 ${strengths.map((row) => `${row.label} ${row.count} 条`).join('、')}`;
  return `将把 ${count} 条修改建议写入稿件${among}。`;
}

export function reviewBatchItemLine(quote: string, replacement: string): string {
  return replacement.length === 0 ? `「${quote}」→（删去）` : `「${quote}」→「${replacement}」`;
}

export function reviewBatchExcludedLine(excluded: number): string {
  return `另有 ${excluded} 条需要逐条确认，不在其中；请在稿件上逐条处理。`;
}

export function reviewBatchCappedLine(maximum: number): string {
  return `一次最多应用 ${maximum} 条；其余的在这次应用之后再准备。`;
}

// ---- the 审阅报告 (V2-UX-REV-009) ---------------------------------------------------------------------

export const REVIEW_REPORT_NOTE = '报告按版本保存：再生成一次得到新的版本，旧版本原样保留。';
export const REVIEW_REPORT_NONE = '还没有生成报告。';
export const REVIEW_REPORT_WAIT_RUNNING = '审阅进行中；结束后再生成报告。';
/** 导出… exports the version on show (Issue #500, S64b part 2); with none generated yet, it waits for one. */
export const REVIEW_EXPORT_NEEDS_REPORT = '先生成报告，再导出。';

// ---- the opened Run --------------------------------------------------------------------------------

export function reviewRunHeading(label: string): string {
  return `${label}审阅`;
}

export function reviewRunMetaLine(scopeLabel: string, revisionLabel: string): string {
  return `${scopeLabel.replaceAll('内容块', '段落')} · ${reviewDraftLabel(revisionLabel)}`;
}

/** 审阅页首的时间到分 (Issue #1524 6.4): the header dates read to the minute, never to the second. */
export function reviewMinuteLabel(iso: string): string {
  // The one day-and-time form of ordinary mode (Issue #1531, review S7).
  return localDayTimeLabel(iso);
}

export function reviewCreatedLine(localInstant: string): string {
  return `创建于 ${localInstant}`;
}

export function reviewAuthorizedLine(localInstant: string): string {
  return technicalWords(`授权于 ${localInstant}`, `开始于 ${localInstant}`);
}

/** What the status line says as each action of the destination starts and ends. */
export const REVIEW_STATUS_LINES = {
  opened: '审阅已打开',
  refreshFailed: '无法刷新审阅。',
  launching: '正在启动审阅…',
  launchFailed: '无法启动这次审阅。',
  started: '已开始审阅；完整计划在任务计划里。',
  continuing: '正在继续审阅…',
  continued: '已继续审阅。',
  continueFailed: '无法继续这次审阅。',
  applying: '正在应用到稿件…',
  applied: '已接受这条修改建议。',
  appliedRecovered: '已接受这条修改建议。写入结果已从记录确认。',
  notApplied: '这次应用没有写入稿件。',
  applyUnknown: '无法确认这次应用的结果；请刷新审阅后查看。',
  keeping: '正在记下保持原定…',
  keepBusy: '上一项处理还没有完成，请稍后再试。',
  markingHandled: '正在标记为已处理…',
  markedHandled: '已标记为已处理。',
  markFailed: '这条批注未能标记为已处理。',
  openingConvert: '正在读取这条批注…',
  convertOpened: '请写出改成什么，再转为修改建议。',
  converting: '正在转为修改建议…',
  converted: '已转为修改建议。',
  convertFailed: '这条批注未能转为修改建议。',
  ignoring: '正在记录忽略的原因…',
  ignored: '已忽略这条发现，原因已记录。',
  ignoreFailed: '这条发现未能忽略。',
  batchPreparing: '正在列出这一类可以一起应用的修改建议…',
  batchPrepareFailed: '无法准备这次应用。',
  reporting: '正在生成审阅报告…',
  reportFailed: '无法生成审阅报告。',
  synthesizing: '正在开始生成统合总结…',
  synthesisStarted: '已开始生成统合总结；逐条发现不变。',
  synthesisWaiting: '联网后生成统合总结。',
  synthesisFailed: '无法生成统合总结。',
  openingText: '正在打开对应的稿件位置…',
  openTextFailed: '无法打开对应的稿件位置。',
  cancelling: '正在取消任务…',
  cancelled: '已取消任务；这次审阅不再继续。',
  cancelFailed: '无法取消任务。',
  // One finding decided in place (Issue #1525); each has its 撤销 in the toast that says it.
  rejecting: '正在记录拒绝…',
  rejected: '已拒绝这条修改建议；原文保留。',
  rejectFailed: '未能拒绝这条修改建议。',
  withdrawingReject: '正在撤回拒绝…',
  rejectWithdrawn: '已撤回拒绝，这条修改建议回到待处理。',
  withdrawFailed: '未能撤回拒绝。',
  undoingApply: '正在撤销应用…',
  applyUndone: '已撤销本次应用。',
  undoApplyFailed: '未能撤销应用。',
} as const;

/** The toast's undo after a finding is decided in place (Issue #1525). */
export const REVIEW_UNDO = '撤销';
/** Closes the line that says what a batch wrote; it only folds the line away (Issue #1525). */
export const REVIEW_BATCH_DONE = '知道了';
/**
 * What a finding decided in place says until it is read again — the service's own words for the same state
 * (`reviewFindingStatus`), so a re-read never rewords the card.
 */
export const REVIEW_SETTLED_DETAILS = {
  rejected: '已拒绝这条修改建议',
  applied: '已接受并应用',
  pending: '待处理',
  resolved: '已标记为已处理',
  converted: '已转为修改建议',
} as const;
/** 设置 › 键盘's fixed key of a focused review card (Issue #1525). */
export const REVIEW_ENTER_KEY_NAME = '回到原文（审阅卡片有焦点时）';

/**
 * 书系检索范围已变化 · 需要重新确认计划 (Issue #64, S29b; SER-024, SER-025): why the Run stopped, what it kept, what cannot be
 * recalled, and the only two ways on.
 */
export const REVIEW_SCOPE_STOP_NOTE = '这次审阅所依据的书系材料已排除在书系检索之外，它在下一次读取前停下了。已经写到稿件上的发现和已形成的结果都保持原样，已经发给模型服务的内容无法收回。只能修改计划并重新授权，或取消任务；不能继续审阅、重试或改用别的材料。';
/** A Run stopped because a material behind its pinned 本社审阅偏好 version was 停止今后使用 (Issue #912; LAUD-008). */
export const REVIEW_INFLUENCE_STOP_NOTE = '这次审阅参考的审阅偏好，或它依据的学习内容，已停止使用，所以在下一次读取前停下了。已经写到稿件上的发现和已形成的结果都保持原样，已经发给模型服务的内容无法收回。只能重新执行（不含该影响），或取消任务；不能继续审阅或重试。';
/** 为什么会影响这个结果 (Issue #912; LAUD-004): the version each category read, and the materials behind it. */
export const REVIEW_INFLUENCE_HEADING = '为什么会影响这个结果';
export const REVIEW_INFLUENCE_NOTE = '审阅偏好只供参考，不是规则或事实证据；这里列出本次读取的版本和来源反馈，可打开来源链查看后续影响。';

export function reviewInfluenceLine(entry: { readonly categoryLabel: string; readonly ordinal: number; readonly sourceCount: number }): string {
  return `${entry.categoryLabel}：参考审阅偏好${technicalWords(` v${entry.ordinal}`)}（来源：${entry.sourceCount} 条已判定反馈）`;
}

/** One material behind a version, by its Book and kind; one 停止今后使用 since says so, and when. */
export function reviewInfluenceMaterialLine(material: { readonly bookTitle: string; readonly withdrawnAt: string | null; readonly provenanceAvailability?: 'available' | 'unavailable' }, kindLabel: string, instant: (iso: string) => string): string {
  return `《${material.bookTitle}》 · ${kindLabel}${material.provenanceAvailability === 'unavailable' ? ' · 原社审阅偏好的来源在本社不可用' : ''}${material.withdrawnAt === null ? '' : ` · ${instant(material.withdrawnAt)} 已停止今后使用`}`;
}

export function reviewInfluenceMore(count: number): string {
  return `另有 ${count} 条反馈，见学习回溯。`;
}

/** What a marked result's remediation was, and when (interaction-spec: the marker states what changed later and when). */
export function reviewMarkerRemediationLine(recordedAt: string, instant: (iso: string) => string): string {
  return `${instant(recordedAt)} 在学习回溯中停止今后使用。`;
}

/** What 取消任务 of such a Run does, said before it is confirmed. */
export const REVIEW_SCOPE_CANCEL_NOTE = '取消后这次审阅不再继续，也不再提供「修改计划并重新授权」；已经写到稿件上的发现和已形成的结果都保持原样。';

export function reviewBatchReadyLine(count: number): string {
  return `将把 ${count} 条修改建议写入稿件；请核对后确认应用。`;
}

export { REVIEW_IGNORE_DEFAULT_REASON } from '../shared/protocol/review-runs.js';
export const REVIEW_BATCH_UNDO_FAILED = '未能撤销本批应用。';
/** 撤销本批应用's outcome: all reversed, or how far it came before one could not be. */
export function reviewBatchUndoneLine(total: number): string {
  return `已撤销 ${total} 条。`;
}

export function reviewBatchAppliedLine(count: number, recovered: boolean): string {
  return `已把 ${count} 条修改建议写入稿件。${recovered ? '写入结果已从记录确认。' : ''}`;
}

export function reviewReportGeneratedLine(version: number): string {
  return `已生成审阅报告${technicalWords(`第 ${version} 版`)}。`;
}

// ---- entry points ----------------------------------------------------------------------------------

/** 工作概览's one line for 审阅 (editor-surfaces §2): the latest Review Run, and what waits for the editor. */
export function reviewOverviewLine(workspace: ReviewWorkspaceProjection): string {
  const latest = workspace.runs[0];
  const stale = workspace.coverage.filter((row) => row.state === 'needs-review').length;
  const staleClause = stale === 0 ? '' : `；${stale} 类需复审`;
  if (latest === undefined) return `审阅 · 还没有审阅记录${staleClause}`;
  const scope = workspace.run?.reviewRunId === latest.reviewRunId ? reviewScopeLine(workspace) : null;
  if (scope) return `审阅 · ${latest.label} · ${scope}${staleClause}`;
  return `审阅 · 最近一次是${latest.label}（${serviceWords(latest.stateLabel)}），待处理 ${latest.findingCounts.pending} 条${staleClause}`;
}

/** 查看任务 on a Mark Card while the mark's Review Run is looked up, and when there is none to open. */
export const REVIEW_VIEW_TASK_RESOLVING = '正在查找这条标记来自哪次审阅…';
export const REVIEW_VIEW_TASK_ABSENT = '找不到产生这条标记的审阅记录。';

export function reviewExcludedHeading(count: number): string { return `未列为发现的 ${count} 条`; }

/** A recorded report's category line: the state, then its reason, each in the editor's words; developer mode reads it as recorded. */
export function reviewReportStateWords(stateLine: string): string {
  const words = withoutLocalRuleCounts(stateLine);
  const colon = words.indexOf('：');
  return technicalWords(stateLine, colon < 0 ? serviceWords(words) : `${serviceWords(words.slice(0, colon))}：${serviceWords(words.slice(colon + 1))}`);
}
