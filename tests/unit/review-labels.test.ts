import { REVIEW_SYNTHESIS_PLAN_LINE } from '../../src/shared/review-synthesis-wording.js';
import { runOf, workspaceOf } from '../support/review-workbench.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { describe, expect, it } from 'vitest';
import {
  reviewInfluenceMaterialLine,
  REVIEW_ACTION_LABELS,
  REVIEW_ANCHOR_CHANGED,
  REVIEW_BATCH_ALL_OR_NONE,
  REVIEW_CAPABILITY_REASON,
  REVIEW_CATEGORY_STATE_PILLS,
  REVIEW_CONSEQUENCE_TERMS,
  REVIEW_COVERAGE_PILLS,
  REVIEW_DESTINATION_ACTIONS,
  REVIEW_EXPORT_NEEDS_REPORT,
  REVIEW_FILTER_ALL,
  REVIEW_FILTER_LABELS,
  REVIEW_IGNORE_LABEL,
  REVIEW_IGNORE_REQUIRED,
  REVIEW_NOT_DO,
  REVIEW_QUICK_START_REASON,
  REVIEW_REPORT_OVERVIEW_COLUMNS,
  REVIEW_RISK_POINT,
  REVIEW_RUN_STATE_PILLS,
  REVIEW_SECTION_LABEL,
  REVIEW_SEVERITY_PILLS,
  REVIEW_STAGE_LABELS,
  REVIEW_STATUS_LINES,
  REVIEW_STATUS_PILLS,
  REVIEW_WORK_GROUP_LABEL,
  reviewAuthorizedLine,
  reviewReportStateWords,
  reviewBatchAppliedLine,
  reviewBatchCappedLine,
  reviewBatchReadyLine,
  reviewCreatedLine,
  reviewReportAppendixLine,
  reviewReportConfigurationLine,
  reviewReportExcludedLine,
  reviewReportGeneratedLine,
  reviewRunHeading,
  reviewRunMetaLine,
  reviewBatchExcludedLine,
  reviewBatchItemLine,
  reviewBatchScopeLine,
  reviewCategoryProgressLine,
  reviewChangedScopeNotes,
  reviewChapterOptionLabel,
  reviewClauseLine,
  reviewCountsLine,
  reviewCoverageChanges,
  reviewCoverageLastReview,
  reviewFindingLocation,
  reviewGenerateReportLabel,
  reviewIgnoreReasonCount,
  reviewIgnoreReasonProblem,
  reviewLiveLine,
  reviewManuscriptLine,
  reviewOverviewLine,
  reviewPlanCategoriesLine,
  reviewReadConsequence,
  reviewReplacementLine,
  reviewReportMustItemLine,
  reviewReportVersionLine,
  reviewTotalLine,
  reviewGroupCountLine,
  reviewMinuteLabel,
  reviewRunLine,
  reviewSendConsequence,
} from '../../src/renderer/review-labels.js';
import type { ReviewChapterOptionProjection, ReviewFindingCountsProjection, ReviewRunCategoryProjection } from '../../src/shared/protocol.js';

// Unit suite for the words of 审阅 (Issue #417; editor-surfaces §4). Every string is compared byte for
// byte, so a wording change is a decision made here and never a drift noticed in a Journey.

it('labels missing historical /2 ancestry separately from a real withdrawal and preserves legacy labels', () => {
  const legacy = { bookTitle: '原始图书标题', withdrawnAt: null };
  expect(reviewInfluenceMaterialLine(legacy, '修改建议', () => '日期')).toBe('《原始图书标题》 · 修改建议');
  expect(reviewInfluenceMaterialLine({ ...legacy, provenanceAvailability: 'available' }, '修改建议', () => '日期')).toBe('《原始图书标题》 · 修改建议');
  expect(reviewInfluenceMaterialLine({ ...legacy, provenanceAvailability: 'unavailable' }, '修改建议', () => '日期')).toBe('《原始图书标题》 · 修改建议 · 原社审阅偏好的来源在本社不可用');
  expect(reviewInfluenceMaterialLine({ ...legacy, withdrawnAt: '2026-10-01T00:00:00Z', provenanceAvailability: 'unavailable' }, '修改建议', () => '真实日期'))
    .toBe('《原始图书标题》 · 修改建议 · 原社审阅偏好的来源在本社不可用 · 真实日期 已停止今后使用');
});

const counts: ReviewFindingCountsProjection = { must: 2, should: 5, note: 1, pending: 6, handled: 1, ignored: 1 };
const manuscript = { manuscriptId: 'm', branchId: 'b', revisionId: 'r', revisionLabel: 'r2', journalSequence: 3, workingDigest: 'd', totalBlocks: 97 };
const first: ReviewChapterOptionProjection = { blockId: 'blk_a', title: '第一章', level: 1, position: 1, endPosition: 15 };
const third: ReviewChapterOptionProjection = { blockId: 'blk_c', title: '第三章', level: 1, position: 26, endPosition: 43 };

function category(overrides: Partial<ReviewRunCategoryProjection>): ReviewRunCategoryProjection {
  return {
    categoryId: 'typos-and-usage', label: '错别字与规范用语', position: 1, output: 'change-suggestion', riskPointsOnly: false, batchApply: true,
    basis: { categoryId: 'typos-and-usage', executor: 'review-category-contract', searchEngine: false, guidelineDocuments: [], procedure: { title: '审阅', version: '1' } }, state: 'waiting', stateLabel: '等待审阅', detail: null, taskIntentId: 'task', planEnvelopeDigest: 'a'.repeat(64),
    modeLabel: '全书审阅', plan: null, progress: null, findingsCount: 0, excludedCount: 0, ...overrides,
  };
}

describe('the words of the 审阅 destination', () => {
  it('names the destination, its group and its persistent actions', () => {
    expect(REVIEW_SECTION_LABEL).toBe('工作 · 审阅');
    expect(REVIEW_WORK_GROUP_LABEL).toBe('工作');
    expect(REVIEW_DESTINATION_ACTIONS).toEqual(['打开稿件', '工作概览']);
    expect(reviewManuscriptLine(manuscript)).toBe('当前稿件：修订版 r2 · 97 个段落');
    expect(reviewManuscriptLine(null)).toBe('这本书还没有稿件；导入稿件后才能审阅。');
    setTechnicalLayerVisible(false);
    expect(reviewManuscriptLine(manuscript)).toBe('当前稿件 · 97 个段落');
    setTechnicalLayerVisible(true);
  });

  it('labels every action with the specification\'s own words', () => {
    expect(REVIEW_ACTION_LABELS).toEqual({
      'new-review': '新建审阅',
      'new-local-check': '本地文字检查',
      'open-search-settings': '设置联网检索',
      'rereview-changed': '只审改动过的章',
      'open-run': '查看这次审阅',
      'open-earlier': '查看那次审阅',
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
      'trial-apply': '接受并应用',
      'trial-cancel': '取消',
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
      'generate-synthesis': '生成统合总结',
      export: '导出',
      'open-manuscript': '打开稿件',
      'open-review': '打开审阅',
      'view-plan': '查看计划',
      // A Run a Series Retrieval Exclusion stopped (Issue #64, S29b; SER-024).
      'scope-redo': '修改计划并重新授权',
      'scope-cancel': '取消任务',
      'influence-redo': '重新执行（不含该影响）',
      'influence-lineage': '查看来源与用途…',
      'scope-cancel-confirm': '确认取消任务',
      'scope-cancel-keep': '不取消',
      capture: '将以上工序保存为可复用工序',
    });
    expect(reviewGenerateReportLabel(null)).toBe('生成报告');
    expect(reviewGenerateReportLabel(2)).toBe('生成新版本');
  });

  it('draws every state with a shape as well as a tone, and never the same shape for two severities', () => {
    expect(REVIEW_COVERAGE_PILLS).toEqual({
      never: { tone: 'neutral', shape: 'ring' },
      current: { tone: 'good', shape: 'circle' },
      'needs-review': { tone: 'attention', shape: 'triangle' },
      unavailable: { tone: 'neutral', shape: 'dash' },
    });
    expect(REVIEW_RUN_STATE_PILLS.running).toEqual({ tone: 'progress', shape: 'half' });
    expect(REVIEW_RUN_STATE_PILLS.failed).toEqual({ tone: 'blocked', shape: 'square' });
    expect(REVIEW_CATEGORY_STATE_PILLS.refused).toEqual({ tone: 'blocked', shape: 'square' });
    expect(REVIEW_CATEGORY_STATE_PILLS.interrupted).toEqual({ tone: 'attention', shape: 'triangle' });
    const severityShapes = Object.values(REVIEW_SEVERITY_PILLS).map((pill) => pill.shape);
    expect(new Set(severityShapes).size).toBe(3);
    expect(Object.values(REVIEW_STATUS_PILLS).map((pill) => pill.shape)).toEqual(['ring', 'check', 'dash']);
    expect(new Set(Object.values(REVIEW_STATUS_PILLS).map((pill) => pill.shape)).size).toBe(3);
  });

  it('reads the coverage matrix and the 审阅记录', () => {
    expect(reviewCoverageLastReview({ lastRunOrdinal: null, lastReviewedRevisionLabel: null })).toBe('—');
    expect(reviewCoverageLastReview({ lastRunOrdinal: 2, lastReviewedRevisionLabel: 'r1' })).toBe('第 2 次 · 读的是 r1');
    expect(reviewCoverageChanges({ changedBlocks: null })).toBe('—');
    expect(reviewCoverageChanges({ changedBlocks: 0 })).toBe('没有改动');
    expect(reviewCoverageChanges({ changedBlocks: 3 })).toBe('改动了 3 个段落');
    expect(reviewRunLine({ label: '第 3 次', categoryLabels: ['错别字与规范用语', '体例与格式'], scopeLabel: '全书', stateLabel: '已完成' }))
      .toBe('第 3 次 · 错别字与规范用语、体例与格式 · 全书 · 已完成');
    expect(reviewCountsLine(counts)).toBe('必须处理 2 · 建议处理 5 · 提示 1 · 待处理 6 · 已处理 1 · 已忽略 1');
    expect(reviewTotalLine(counts)).toBe('共 8 条');
  });

  it('states the four consequences of 新建审阅 before any plan exists', () => {
    expect(REVIEW_CONSEQUENCE_TERMS).toEqual(['会读取', '会发送', '不会做', '费用']);
    expect(REVIEW_NOT_DO).toBe('不会直接修改稿件；不读范围外正文；不导出或发布；不存里程碑。');
    // A Review Run never takes a 默认执行规则: there is nothing to set first, so nothing says it is not set yet.
    expect(REVIEW_QUICK_START_REASON).toBe('快速开始先准备所选类别的计划；只有匹配这本书的默认执行规则才会开始，否则先看计划。');
    const none = { from: null, to: null };
    expect(reviewReadConsequence(null, manuscript, none)).toBe('选好范围后显示');
    expect(reviewReadConsequence('whole', manuscript, none)).toBe('当前稿件（修订版 r2）的全部 97 个段落');
    expect(reviewReadConsequence('chapters', manuscript, { from: first, to: null })).toBe('选好起止的章后显示');
    expect(reviewReadConsequence('chapters', manuscript, { from: first, to: third })).toBe('所选各章：从「第一章」到「第三章」（段落 1–43）');
    setTechnicalLayerVisible(false);
    expect(reviewReadConsequence('whole', manuscript, none)).toBe('当前稿件的全部 97 个段落');
    expect(reviewReadConsequence('chapters', manuscript, { from: first, to: third })).toBe('所选各章：从「第一章」到「第三章」 · 第 1–43 段');
    setTechnicalLayerVisible(true);
    expect(reviewReadConsequence('changed', manuscript, none)).toBe('每一类上次审阅之后改动过的章；没有审阅过的类别不能这样审');
    expect(reviewReadConsequence('selection', manuscript, none)).toBe('稿件里选中的文字');
    expect(reviewSendConsequence([])).toBe('选好类别后显示');
    expect(reviewSendConsequence([{ label: '情节逻辑与前后一致', modelFree: true }], true)).toBe('只读基线分析的线索，不发送任何内容。');
    expect(reviewSendConsequence([{ label: '错别字与规范用语', modelFree: false }], true)).toBe('所读范围内的稿件正文和所选类别的规范条款，发往为审阅配置的模型服务。' + REVIEW_SYNTHESIS_PLAN_LINE);
    expect(reviewSendConsequence([{ label: '错别字与规范用语', modelFree: false }, { label: '情节逻辑与前后一致', modelFree: true }], true))
      .toBe('所读范围内的稿件正文和所选类别的规范条款，发往为审阅配置的模型服务；「情节逻辑与前后一致」只读基线分析的线索，不发送。' + REVIEW_SYNTHESIS_PLAN_LINE);
    expect(reviewChapterOptionLabel(third)).toBe('第三章（段落 26–43）');
  });

  it('names a prepared plan in one line beside 查看计划, which opens the rest in the Task Drawer (S72)', () => {
    expect(reviewPlanCategoriesLine(3)).toBe('3 个类别，授权一次后逐类审阅');
    expect(REVIEW_ACTION_LABELS['view-plan']).toBe('查看计划');
  });

  it('keeps no authorization action of its own: the Run\'s one approval is the drawer bar\'s 开始任务 (S74a A5)', () => {
    expect(Object.keys(REVIEW_ACTION_LABELS)).not.toContain('authorize');
    expect(Object.values(REVIEW_ACTION_LABELS)).not.toContain('授权并开始审阅');
    expect(Object.keys(REVIEW_STATUS_LINES).filter((key) => key.startsWith('authoriz'))).toEqual([]);
  });

  it('states a running category by its measured facts and a settled one by what it found', () => {
    const startedAt = '2026-09-21T10:00:00.000Z';
    const running = category({
      state: 'running', stateLabel: '正在审阅',
      progress: {
        unitsTotal: 8, unitsSettled: 3, currentUnitOrdinal: 4, currentUnitStartedAt: startedAt, attemptState: 'awaiting-response',
        completedAttempts: 3, longestSettledUnitMs: 60_000, stage: 'units', lastTransitionAt: startedAt,
      },
    });
    const now = Date.parse(startedAt) + 65_000;
    expect(reviewCategoryProgressLine(running, now)).toBe('正在逐个阅读范围审阅 · 已读完 3 / 8 个阅读范围 · 正在读第 4 个 · 本步已用时 01:05 · 等待模型响应 · 已完成模型回合 3 次');
    expect(reviewCategoryProgressLine(running, Date.parse(startedAt) + 125_000).startsWith('本步骤用时已超过通常水平。正在逐个阅读范围审阅')).toBe(true);
    expect(reviewCategoryProgressLine(category({ state: 'settled', stateLabel: '已完成 · 发现可处理', findingsCount: 12, excludedCount: 2 }), now))
      .toBe('12 条发现，已标在稿件上；另有 2 条无法在稿件上定位，没有列为发现');
    expect(reviewCategoryProgressLine(category({ state: 'settled', findingsCount: 0, detail: null, excludedCount: 0 }), now)).toBe('本次没有新发现');
    expect(reviewCategoryProgressLine(category({ state: 'settled', stateLabel: '已完成 · 发现可处理', findingsCount: 4 }), now)).toBe('4 条发现，已标在稿件上');
    expect(reviewCategoryProgressLine(category({ state: 'waiting' }), now)).toBe('排在前面的类别完成后开始');
    expect(reviewCategoryProgressLine(category({ state: 'refused', stateLabel: '未能开始', detail: '先完成基线分析，才有前后不一致的线索。' }), now))
      .toBe('先完成基线分析，才有前后不一致的线索。');
    expect(reviewCategoryProgressLine(category({ state: 'failed', stateLabel: '运行失败' }), now)).toBe('运行失败');
    expect(REVIEW_STAGE_LABELS).toEqual({
      units: '正在逐个阅读范围审阅',
      'cross-unit-reduction': '正在跨范围比对',
      'assurance-sampling': '正在抽样复核',
      'run-report-reflection': '发现已保存，正在写运行报告',
    });
    expect(reviewLiveLine('第 2 次', running)).toBe('第 2 次审阅 · 错别字与规范用语 · 已读完 3 / 8 个阅读范围');
    expect(reviewLiveLine('第 2 次', category({ state: 'settled', stateLabel: '已完成 · 发现可处理' }))).toBe('第 2 次审阅 · 错别字与规范用语 · 已完成 · 发现可处理');
  });

  it('reads a finding: where it is, what it proposes, what it rests on, and never a verdict', () => {
    const chapters = [{ blockId: 'chapter', title: '第二章 老街', position: 5, endPosition: 9, level: 1 }];
    expect(reviewFindingLocation({ chapterBlockId: 'chapter', chapterTitle: '第二章 老街', blockPosition: 7 }, chapters)).toBe('第二章 老街｜段落 2');
    expect(reviewFindingLocation({ chapterBlockId: null, chapterTitle: null, blockPosition: 2 }, chapters)).toBe('章节之外｜段落 2');
    expect(reviewFindingLocation({ chapterBlockId: null, chapterTitle: null, blockPosition: 2 }, [])).toBe('全书｜段落 2');
    expect(reviewFindingLocation({ chapterTitle: '第二章 老街', blockPosition: 7 })).toBe('段落 7');
    expect(reviewFindingLocation({ chapterTitle: null, blockPosition: 12 })).toBe('段落 12');
    expect(reviewFindingLocation({ chapterTitle: null, blockPosition: null })).toBe('所在的段落已不在当前稿件中');
    expect(reviewReplacementLine('他们')).toBe('改为「他们」');
    expect(reviewReplacementLine('')).toBe('建议删去这段文字');
    expect(reviewClauseLine({ documentTitle: '通用规范汉字用字', clauseId: 'C1', text: '用规范字。' })).toBe('依据：条款 C1 · 通用规范汉字用字：用规范字。');
    expect(reviewClauseLine({ documentTitle: '新闻稿 · 版本 2 · 修订 r2 · 第 3 段（只读）', clauseId: 'deliverable/news-release/3', text: '合成片段。' }))
      .toBe('比对来源（只读）：新闻稿 · 版本 2 · 修订 r2 · 第 3 段（只读）：合成片段。');
    expect(REVIEW_RISK_POINT).toBe('需人工复核的风险点');
    expect(REVIEW_ANCHOR_CHANGED).toBe('原文已变，未能在稿件上标出');
    expect(REVIEW_CAPABILITY_REASON).toBe('请先打开稿件再处理这条发现。');
    expect(REVIEW_FILTER_LABELS).toEqual({ category: '类别', severity: '严重度', status: '状态', chapter: '章' });
    expect(REVIEW_FILTER_ALL).toBe('全部');
  });

  it('holds 忽略并说明 to a reason the service will take', () => {
    expect(REVIEW_IGNORE_LABEL).toBe('忽略原因 · 必填，最多 500 字');
    expect(reviewIgnoreReasonProblem('')).toBe(REVIEW_IGNORE_REQUIRED);
    expect(reviewIgnoreReasonProblem('   ')).toBe('忽略一条发现需要说明原因。');
    expect(reviewIgnoreReasonProblem(`  ${'字'.repeat(500)}  `)).toBeNull();
    expect(reviewIgnoreReasonProblem('字'.repeat(501))).toBe('原因不能超过 500 个字。');
    // Characters, not UTF-16 code units: 500 characters outside the Basic Multilingual Plane still fit.
    expect(reviewIgnoreReasonProblem('𠀀'.repeat(500))).toBeNull();
    expect(reviewIgnoreReasonCount(' 作者坚持 ')).toBe('4 / 500 字');
  });

  it('states the batch write scope before 确认应用', () => {
    // One whole sentence, with the count per strength inside it; the strip sets whole sentences one after another.
    expect(reviewBatchScopeLine(3)).toBe('将把 3 条修改建议写入稿件。');
    expect(reviewBatchScopeLine(3, [{ label: '国家规范（应改）', count: 2 }, { label: '辞书推荐（建议改）', count: 1 }])).toBe('将把 3 条修改建议写入稿件，其中 国家规范（应改） 2 条、辞书推荐（建议改） 1 条。');
    expect(reviewBatchItemLine('的的', '的')).toBe('「的的」→「的」');
    expect(reviewBatchItemLine('多余', '')).toBe('「多余」→（删去）');
    expect(reviewBatchExcludedLine(2)).toBe('另有 2 条需要逐条确认，不在其中；请在稿件上逐条处理。');
    expect(reviewBatchCappedLine(500)).toBe('一次最多应用 500 条；其余的在这次应用之后再准备。');
    expect(REVIEW_BATCH_ALL_OR_NONE).toBe('确认后一次写入：全部写入，或一条也不写。');
  });

  it('versions the 审阅报告 and says why export waits', () => {
    expect(REVIEW_EXPORT_NEEDS_REPORT).toBe('先生成报告，再导出。');
    expect(reviewReportVersionLine(2, '2026/09/21 18:00:00')).toBe('第 2 版 · 生成于 2026/09/21 18:00:00');
    expect(reviewReportMustItemLine({ categoryLabel: '错别字与规范用语', locationLabel: '段落 3', quote: '的的', note: '重复。', statusLabel: '待处理' }))
      .toBe('错别字与规范用语 · 段落 3 · 「的的」 · 重复。 · 待处理');
    expect(REVIEW_REPORT_OVERVIEW_COLUMNS).toEqual(['类别', '状态', '发现']);
    expect(reviewReportExcludedLine(0)).toBe('列出的发现都已在稿件上定位');
    expect(reviewReportExcludedLine(2)).toBe('另有 2 条无法在稿件上定位，没有列为发现');
    expect(reviewReportConfigurationLine('1')).toBe('审阅配置第 1 版');
    expect(reviewReportAppendixLine({
      label: '错别字与规范用语',
      guidelineDocuments: [{ issuer: 'AI7 内置默认', title: '错别字与规范用语审读要点', version: '1' }],
      procedure: { title: '逐段审读', version: '1' },
    })).toBe('错别字与规范用语：AI7 内置默认 · 错别字与规范用语审读要点（第 1 版）；工序：逐段审读（第 1 版）');
    expect(reviewReportAppendixLine({ label: '情节逻辑与前后一致', guidelineDocuments: [], procedure: { title: '线索转批注', version: '2' } }))
      .toBe('情节逻辑与前后一致：没有规范文件；工序：线索转批注（第 2 版）');
    expect(reviewReportGeneratedLine(3)).toBe('已生成审阅报告第 3 版。');
  });

  it('names the opened Run and says what each action came to', () => {
    expect(reviewRunHeading('第 3 次')).toBe('第 3 次审阅');
    expect(reviewRunMetaLine('全书', 'r2')).toBe('全书 · 第 2 稿');
    expect(reviewCreatedLine('2026/09/21 18:00:00')).toBe('创建于 2026/09/21 18:00:00');
    expect(reviewAuthorizedLine('2026/09/21 18:01:00')).toBe('授权于 2026/09/21 18:01:00');
    expect(reviewBatchReadyLine(3)).toBe('将把 3 条修改建议写入稿件；请核对后确认应用。');
    expect(reviewBatchAppliedLine(3, false)).toBe('已把 3 条修改建议写入稿件。');
    expect(reviewBatchAppliedLine(3, true)).toBe('已把 3 条修改建议写入稿件。写入结果已从记录确认。');
    expect(REVIEW_STATUS_LINES.applied).toBe('已接受这条修改建议。');
    expect(REVIEW_STATUS_LINES.appliedRecovered).toBe('已接受这条修改建议。写入结果已从记录确认。');
    expect(REVIEW_STATUS_LINES.applyUnknown).toBe('无法确认这次应用的结果；请刷新审阅后查看。');
    expect(REVIEW_STATUS_LINES.ignored).toBe('已忽略这条发现，原因已记录。');
  });

  it('reads 审阅 in one line on 工作概览', () => {
    const summary = { reviewRunId: 'run', ordinal: 2, label: '第 2 次', createdAt: '', scopeLabel: '全书', categoryLabels: ['错别字与规范用语'], state: 'settled' as const, stateLabel: '已完成', findingCounts: counts, reportVersion: null, historicalMarker: null };
    const row = (state: 'current' | 'needs-review') => ({ categoryId: 'x', label: 'x', state, stateLabel: '', lastRunOrdinal: 2, lastReviewedRevisionLabel: 'r1', changedBlocks: 0, unavailableReason: null });
    expect(reviewOverviewLine(workspaceOf())).toBe('审阅 · 还没有审阅记录');
    expect(reviewOverviewLine(workspaceOf({ runs: [summary], coverage: [row('current')] }))).toBe('审阅 · 最近一次是第 2 次（已完成），待处理 6 条');
    expect(reviewOverviewLine(workspaceOf({ runs: [summary], coverage: [row('needs-review'), row('needs-review')] }))).toBe('审阅 · 最近一次是第 2 次（已完成），待处理 6 条；2 类需复审');
    const run = runOf({ reviewRunId: 'run', categories: runOf().categories.slice(1, 2), findingCounts: { ...counts, pending: 8 } });
    expect(reviewOverviewLine(workspaceOf({ runs: [summary], run }))).toContain('已查全书 1 类、8 待看、尚未全面审阅');
  });
});

describe('the note beside 只审改动过的章 (Issue #716)', () => {
  it('names each chosen category whose coverage row carries one, and nothing for an unavailable row or one not chosen', () => {
    const rows = [
      { categoryId: 'typos-and-usage', label: '错别字与规范用语', state: 'needs-review' as const, unavailableReason: '记录无法核对。' },
      { categoryId: 'style-and-format', label: '体例与格式', state: 'current' as const, unavailableReason: '只往回查了最近 512 次审阅。' },
      { categoryId: 'plot-consistency', label: '情节一致性', state: 'current' as const, unavailableReason: null },
      { categoryId: 'series-consistency', label: '书系一致性', state: 'unavailable' as const, unavailableReason: '不能运行。' },
    ];
    const all = new Set(rows.map((row) => row.categoryId));
    expect(reviewChangedScopeNotes(rows, all)).toEqual(['错别字与规范用语：记录无法核对。', '体例与格式：只往回查了最近 512 次审阅。']);
    expect(reviewChangedScopeNotes(rows, new Set(['style-and-format', 'plot-consistency']))).toEqual(['体例与格式：只往回查了最近 512 次审阅。']);
    expect(reviewChangedScopeNotes(rows, new Set())).toEqual([]);
  });
});

it('reports loaded group counts and the latest ordinal truthfully', () => {
  expect(reviewGroupCountLine(3, 57)).toBe('显示 3 / 57 条');
  expect(reviewGroupCountLine(57, 57)).toBe('本类 57 条');
  setTechnicalLayerVisible(false);
  expect(reviewCoverageLastReview({ lastRunOrdinal: 5, lastReviewedRevisionLabel: 'r2' })).toBe('最近：第 5 次审阅');
  setTechnicalLayerVisible(true);
});

it('formats header timestamps to the minute, in the one day-and-time form (Issue #1531)', () => {
  const at = new Date(new Date().getFullYear(), 10, 17, 13, 42, 59);
  expect(reviewMinuteLabel(at.toISOString())).toBe('11 月 17 日 13:42');
  expect(reviewMinuteLabel(new Date(2020, 0, 2, 3, 4).toISOString())).toBe('2020 年 1 月 2 日 03:04');
});

it('reads a report\'s category line without rule numbers or bookkeeping counts, and whole in developer mode (Issue #1958)', () => {
  const counted = (rule: string, found: number) => `${rule}：检查12，排除1，跳过0，未识别0，无发现11，发现${found}，错误0，未启用0，不适用0`;
  const limit = '按所选离线规则与词表检查；未检查、未识别或无发现均不表示整部标准合规。';
  const recorded = `已完成 ${limit} ${counted('P01/v1', 0)}；${counted('V01/v2', 5)}`;
  setTechnicalLayerVisible(false);
  try {
    expect(reviewReportStateWords(recorded)).toBe(`已完成 ${limit}`);
    expect(reviewReportStateWords('未能开始：主编辑角色缺少固定的凭据引用元数据。')).toBe('未能开始：主编辑模型缺少已保存的密钥信息。');
    expect(reviewReportStateWords('未能开始：先完成基线分析，才有前后不一致的线索。')).toBe('未能开始：先完成基线分析，才有前后不一致的线索。');
  } finally { setTechnicalLayerVisible(true); }
  expect(reviewReportStateWords(recorded)).toBe(recorded);
});
