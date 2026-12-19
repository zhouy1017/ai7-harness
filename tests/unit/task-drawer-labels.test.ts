import { unconfirmedLine } from '../../src/renderer/task-drawer-labels.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { TaskPlanProjection, TaskPlanStartProjection, TaskPlanStateKey } from '../../src/shared/protocol.js';
import { IPC_CHANNELS, TASK_PLAN_KINDS } from '../../src/shared/protocol.js';
import {
  TASK_BAR_CANCEL_FAILED,
  TASK_BAR_BLOCKED_CANCEL_NOTE,
  TASK_BAR_CANCEL_WAIT,
  TASK_BAR_CANCELLED,
  TASK_BAR_CONNECT,
  TASK_BAR_NOTES,
  TASK_BAR_OUTCOMES,
  TASK_BAR_RECONFIRM,
  TASK_BAR_RECORDED,
  TASK_BAR_REVISE,
  TASK_BAR_REVISE_REASON,
  TASK_BAR_RUN_LINKS,
  TASK_BAR_SAVE_DRAFT,
  TASK_BAR_SAVED,
  TASK_BAR_OFFLINE_LATER,
  TASK_BAR_WAITS_FOR_CONNECTIVITY,
  TASK_BAR_PLAN_MOVED_ELSEWHERE,
  TASK_BAR_START_WHEN_ONLINE_OPERATIONS,
  TASK_BAR_SAVE_DRAFT_ONLY,
  TASK_BAR_QUEUED_NOTE,
  TASK_BAR_QUEUED_STATUS,
  TASK_BAR_SLOT_BUSY,
  TASK_BAR_START,
  TASK_BAR_START_WHEN_ONLINE,
  TASK_BAR_STATEMENT,
  TASK_BAR_WAITING_FOR_CONNECTION,
  TASK_BAR_WAITING_FOR_SLOT,
  TASK_BAR_WAITING_NOTE,
  TASK_BAR_WAITING_SLOT_NOTE,
  TASK_DRAWER_BACK,
  TASK_DRAWER_BACK_TITLE,
  TASK_DRAWER_FOOTER,
  taskDrawerFooter,
  TASK_DRAWER_MODE_KEY,
  TASK_DRAWER_MODES,
  TASK_DRAWER_SCREENS,
  TASK_DRAWER_TITLE,
  TASK_PLAN_BOUNDARY_COLUMNS,
  TASK_PLAN_CEILING_NOTE,
  TASK_PLAN_COMPACT_TERMS,
  TASK_PLAN_DEFAULT_RULE,
  TASK_PLAN_DEFAULT_RULE_FAILED,
  TASK_PLAN_DEFAULT_RULE_HEADING,
  taskPlanDefaultRuleHeading,
  TASK_PLAN_DEFAULT_RULE_LEAD,
  TASK_PLAN_VIEW_RULES,
  TASK_PLAN_DRIFT_COLUMNS,
  TASK_PLAN_DRIFT_HEADING,
  TASK_PLAN_DRIFT_VIEW,
  TASK_PLAN_EDIT_REASON,
  TASK_PLAN_FULL_LINK,
  TASK_PLAN_MATERIALITY_LABELS,
  TASK_PLAN_OPEN,
  TASK_PLAN_OPEN_START,
  TASK_PLAN_SCOPE_TERMS,
  TASK_PLAN_SECTIONS,
  TASK_PLAN_SERVICE_TERMS,
  TASK_PLAN_STATE_PILLS,
  TASK_BAR_CANCEL_CONFIRM,
  TASK_BAR_CANCEL_IMPACT_HEADING,
  TASK_BAR_CANCEL_KEEP,
  TASK_BAR_CANCEL_RUN,
  TASK_BAR_CANCELLING_NOTE,
  TASK_BAR_CANCELLED_NOTE,
  TASK_BAR_PAUSE,
  TASK_BAR_PAUSING_NOTE,
  TASK_BAR_REDO_CONFIRM,
  TASK_BAR_REDO_HEADING,
  TASK_BAR_REDO_KEEP,
  TASK_BAR_REDOING_NOTE,
  TASK_BAR_DISCARD_EDITS,
  TASK_BAR_SAVE_DRAFT_EDITING_REASON,
  TASK_BAR_UPDATE_PLAN,
  TASK_PLAN_EDIT_ADAPTATION_WITHDRAWN,
  TASK_PLAN_EDIT_ASK_FIRST_NOTE,
  TASK_PLAN_EDIT_ADAPTATION_ASK_FIRST,
  taskPlanEditAskFirst,
  TASK_PLAN_CLARIFICATION_DEFER,
  TASK_PLAN_CLARIFICATION_FAILED,
  TASK_PLAN_CLARIFICATION_HEADING,
  TASK_PLAN_CLARIFICATION_RECOMMENDED,
  TASK_PLAN_CLARIFICATION_RECORD,
  TASK_PLAN_CLARIFICATION_REOPEN,
  TASK_PLAN_CLARIFICATION_SUBMIT,
  TASK_PLAN_CLARIFICATION_SUBMIT_REASON,
  TASK_PLAN_CLARIFICATION_SUBMITTED,
  TASK_BAR_AWAITING_ANSWER,
  taskBarAwaitingAnswerNote,
  taskBarQuestionsNote,
  TASK_PLAN_EDIT_RESTORE,
  TASK_PLAN_EDIT_STEP_REMOVED,
  TASK_PLAN_EDIT_STEPS_NOTE,
  TASK_PLAN_EDIT_TAG,
  taskPlanEditCount,
  taskPlanEditCountAfterDrift,
  taskPlanEditRemoveStep,
  taskPlanEditWithdraw,
  taskPlanLastEdit,
  TASK_BAR_RESUME,
  TASK_BAR_REDO,
  TASK_PLAN_ACTIVITY_STALE,
  TASK_PLAN_ACTIVITY_TITLE,
  TASK_PLAN_ACTIVITY_UNREPORTED,
  groupedCount,
  taskBarSummary,
  taskBarContinuationNote,
  taskBarResumeOutcome,
  taskBarResumableStatement,
  taskBarResumableStatus,
  taskPlanActivityIsStale,
  taskPlanActivityRows,
  taskBarView,
  taskDrawerModeOf,
  taskPlanChips,
  taskPlanCompactRows,
  taskPlanDefaultRuleCurrent,
  taskPlanDefaultRuleSet,
  taskPlanQuickStartFellBack,
  taskPlanDefaultRuleLead,
  taskPlanQuickStarted,
  taskPlanSavedLine,
  taskPlanSummaryLine,
  parseBudgetCeiling,
  TASK_BAR_ADJUST_BUDGET_REDO,
  TASK_BAR_BUDGET_LAUNCH_NOTE,
  TASK_BAR_VIEW_PARTIAL,
  TASK_PLAN_BUDGET_APPLY,
  TASK_PLAN_BUDGET_CANCEL,
  TASK_PLAN_BUDGET_HINT,
  TASK_PLAN_BUDGET_INPUT,
  TASK_PLAN_BUDGET_INVALID,
  TASK_PLAN_BUDGET_NOTE,
  TASK_PLAN_BUDGET_REMOVE,
  TASK_PLAN_BUDGET_SET,
  taskBarBudgetStopNote,
  taskPlanBudgetEdited,
  TASK_BAR_RESOLVE_MODEL_SERVICE,
  taskBarAccountLimitNote,
  taskBarUnconfirmedHeading,
  TASK_BAR_VIEW_UNCONFIRMED,
  taskBarOutcomeUnknownNote,
  taskBarUnconfirmedUnit,
  TASK_BAR_REPREPARE,
  taskBarReprepareNote,
} from '../../src/renderer/task-drawer-labels.js';
import { localInstantLabel } from '../../src/renderer/plan-preview-labels.js';
import { taskPlanFixture } from '../support/task-plan-fixture.js';

// The Task Drawer's own words (Issue #418, plan slice S72; editor-surfaces §6 ③, §10): the header, the two
// modes and the one the drawer opens in, the goal block's chips (D5), the five rows of 精简 and the six
// sections of 完整 (D6), the words §10 fixes for a plan whose key content changed (D8), and the footer
// PLAN-007 fixes. Pure strings, pinned byte for byte.

const plan = taskPlanFixture;

/** The same plan with only its bar's facts moved. */
/** A relaunch recipe (Issue #1680): the drawer offers 重新开始… wherever a plan carries one. */
const RELAUNCH = { operation: 'launchBaselineAnalysis', input: {}, summary: ['重新开始一项新任务，已完成的内容不会带入。'], cancelsFirst: null } as unknown as NonNullable<TaskPlanProjection['relaunch']>;

function barOf(start: Partial<TaskPlanStartProjection>, overrides: Partial<TaskPlanProjection> = {}): TaskPlanProjection {
  const base = plan(overrides);
  return { ...base, start: { ...base.start, ...start } };
}

describe('the drawer', () => {
  it('names itself, its header actions and its footer in §6\'s and PLAN-007\'s words', () => {
    expect(TASK_DRAWER_TITLE).toBe('任务计划');
    expect(TASK_DRAWER_BACK).toBe('← 任务');
    expect(TASK_DRAWER_BACK_TITLE).toBe('回到这本书的任务');
    expect(TASK_DRAWER_FOOTER).toBe('计划说明，不是运行授权');
    // Stage re-check (0.7.9): developer mode keeps the sentence; an ordinary editor reads what a plan is until the Task starts, then nothing;
    // and the stylesheet never draws a line still marked as developer mode's, whatever the drawer painted last.
    setTechnicalLayerVisible(true);
    expect([taskDrawerFooter(false), taskDrawerFooter(true)]).toEqual([TASK_DRAWER_FOOTER, TASK_DRAWER_FOOTER]);
    setTechnicalLayerVisible(false);
    expect([taskDrawerFooter(false), taskDrawerFooter(true)]).toEqual(['这里只是计划；开始任务之后才会运行。', null]);
    setTechnicalLayerVisible(true);
    const css = readFileSync('src/renderer/styles.css', 'utf8');
    expect(css).toContain(':root[data-technical-layer-visible="false"] .task-drawer-footer[data-developer-line] { display: none; }');
    // On the manuscript a notice sits in the header band, clear of the toolbar's controls (改稿方式) and under the Task Drawer;
    // on 审阅 too, clear of the Run header's controls (查看计划).
    expect(css).toContain('body:has(#screen[data-screen="editor"]) .toast { top: .4rem; z-index: 20; }');
    expect(css).toContain('body:has(#screen[data-screen="book-review"]) .toast { top: .4rem; z-index: 20; }');
    expect(TASK_PLAN_OPEN).toBe('查看计划');
  });

  it('opens in 精简 unless 完整 is what the editor chose last, and never trusts anything else it reads back', () => {
    expect(TASK_DRAWER_MODES).toEqual({ compact: '精简', full: '完整' });
    expect(TASK_DRAWER_MODE_KEY).toBe('ai7.taskDrawer.mode');
    expect(taskDrawerModeOf(null)).toBe('compact');
    expect(taskDrawerModeOf('compact')).toBe('compact');
    expect(taskDrawerModeOf('full')).toBe('full');
    expect(taskDrawerModeOf('FULL')).toBe('compact');
    expect(taskDrawerModeOf('')).toBe('compact');
  });

  it('stays beside the manuscript, 工作概览 (also right after an import), ②A and ②B only (D3)', () => {
    expect(TASK_DRAWER_SCREENS).toEqual(['editor', 'book-overview', 'imported', 'book-analysis', 'book-review', 'book-evaluation']);
  });

  it('gives every state a tone and a shape, so the pill never speaks by colour alone', () => {
    const keys: TaskPlanStateKey[] = [
      'ready', 'changed', 'unconnected', 'offline', 'recorded', 'blocked', 'waiting', 'queued', 'running', 'settled', 'stopped', 'cancelled',
      'cancelling', 'cancelled-after-start', 'pausing', 'paused', 'resumable', 'awaiting-clarification', 'budget-reached', 'account-limit',
      'plan-moved', 'outcome-unknown',
    ];
    expect(Object.keys(TASK_PLAN_STATE_PILLS).sort()).toEqual([...keys].sort());
    // 已停止 · 预算已达上限 (Issue #51, S16a) asks for the editor: never the blocked square of 已中断.
    expect(TASK_PLAN_STATE_PILLS['budget-reached']).toEqual({ tone: 'attention', shape: 'square' });
    expect(TASK_PLAN_STATE_PILLS['budget-reached']).not.toEqual(TASK_PLAN_STATE_PILLS.stopped);
    // 模型服务账户限额 (Issue #51, S16b) never reads as 任务已中断 · 可续行 without colour (RUN-012).
    expect(TASK_PLAN_STATE_PILLS['account-limit'].shape).not.toBe(TASK_PLAN_STATE_PILLS.resumable.shape);
    // 结果待确认 (Issue #51, S16c) never reads as 可续行 nor as a failure's square without colour (COPY-009).
    expect(TASK_PLAN_STATE_PILLS['outcome-unknown'].shape).not.toBe(TASK_PLAN_STATE_PILLS.resumable.shape);
    expect(TASK_PLAN_STATE_PILLS['outcome-unknown'].shape).not.toBe(TASK_PLAN_STATE_PILLS.stopped.shape);
    // 需要重新确认计划 (Issue #536) is a plan decision, never 派发前已阻止's blocked square.
    expect(TASK_PLAN_STATE_PILLS['plan-moved'].shape).not.toBe(TASK_PLAN_STATE_PILLS.blocked.shape);
    expect(new Set(keys.map((key) => TASK_PLAN_STATE_PILLS[key].shape)).size).toBeGreaterThan(4);
    // 模型未连接 is its own shape among the pre-start states: it never reads as 计划已变化 without colour.
    expect(TASK_PLAN_STATE_PILLS.unconnected.shape).not.toBe(TASK_PLAN_STATE_PILLS.changed.shape);
    expect(TASK_PLAN_STATE_PILLS.unconnected.shape).not.toBe(TASK_PLAN_STATE_PILLS.ready.shape);
    // So is 离线 (Issue #502); a waiting Run never reads as a running one, nor a cancelled one as 已中断 (OFF-012).
    const preStart = (['ready', 'changed', 'unconnected', 'offline'] as const).map((key) => TASK_PLAN_STATE_PILLS[key].shape);
    expect(new Set(preStart).size).toBe(preStart.length);
    expect(TASK_PLAN_STATE_PILLS.waiting.shape).not.toBe(TASK_PLAN_STATE_PILLS.running.shape);
    expect(TASK_PLAN_STATE_PILLS.cancelled.shape).not.toBe(TASK_PLAN_STATE_PILLS.stopped.shape);
    // A Run cancelled after it began is 已取消 as well, never 已中断 (Issue #422, CTRL-005); 正在取消 is still under way.
    expect(TASK_PLAN_STATE_PILLS['cancelled-after-start']).toEqual(TASK_PLAN_STATE_PILLS.cancelled);
    expect(TASK_PLAN_STATE_PILLS.cancelling).toEqual({ tone: 'attention', shape: 'half' });
  });
});

describe('the goal block (D5)', () => {
  it('lists 书 · 位置 · 已选字数 · 任务输入修订版 · 工序 in order, and leaves out a count no single range has', () => {
    expect(taskPlanChips(plan().goal.chips)).toEqual([
      { key: 'book', text: '合成书名' },
      { key: 'position', text: '全书' },
      { key: 'selected', text: '已选 12,345 字' },
      { key: 'revision', text: '任务输入修订版 r2' },
      { key: 'procedure', text: '工序「基线分析」' },
    ]);
    expect(taskPlanChips({ ...plan().goal.chips, selectedGraphemes: null }).map((chip) => chip.key)).toEqual(['book', 'position', 'revision', 'procedure']);
    expect(groupedCount(1240)).toBe('1,240');
  });

  it('says the saved revision leaves the Task untouched by later editing (TASK-039/040), and why 修改 waits', () => {
    expect(taskPlanSavedLine('r2')).toBe('已为任务保存修订版 r2，之后的编辑不影响这项任务。');
    expect(TASK_PLAN_EDIT_REASON).toBe('修改任务说法随撰写框提供');
  });
});

describe('精简 and 完整 (D6)', () => {
  // The suite's setup shows the technical layer; each test here says which layer it reads and leaves it shown.
  beforeEach(() => setTechnicalLayerVisible(true));
  afterEach(() => setTechnicalLayerVisible(true));

  it('reads 精简 in ordinary mode as four rows with no 不会 (ADR 0096 §4.2), keeping what it reads, sends and costs', () => {
    setTechnicalLayerVisible(false);
    expect(taskPlanCompactRows(plan())).toEqual([
      ['处理', '只处理任务卡所列范围，不参考其他材料。'],
      ['发送', '只在本机处理。'],
      ['会得到', '一份基线分析。'],
      ['中途', '预计无需参与，可随时暂停或取消。'],
    ]);
    const sending = plan({ service: { ...plan().service, send: '范围内正文发往已选模型', usage: '达到 80,000 tokens 后不再发送新的请求（8 个阅读范围）' } });
    expect(Object.fromEntries(taskPlanCompactRows(sending))['发送']).toBe('发往本次选择的模型。');
    expect(taskPlanCompactRows(sending).some(([term]) => term === '不会')).toBe(false);
  });

  it('reads 精简 on the technical layer as the five rows and the way to the whole plan', () => {
    expect(TASK_PLAN_COMPACT_TERMS).toEqual(['处理', '发送', '会得到', '不会', '中途']);
    expect(TASK_PLAN_FULL_LINK).toBe('完整计划（6 段）');
    expect(taskPlanCompactRows(plan())).toEqual([
      ['处理', '只处理任务卡所列范围，不参考其他材料。'],
      ['发送', '不发送，无模型用量。'],
      ['会得到', '一份基线分析。'],
      ['不会', '不改稿、导出发布。'],
      ['中途', '预计无需参与，可随时暂停或取消。'],
    ]);
  });

  it('derives compact usage and non-effects from the plan facts', () => {
    const original = plan();
    const rowsFor = (fact: string) => Object.fromEntries(taskPlanCompactRows(plan({
      notDo: { ...original.notDo, editorial: [...original.notDo.editorial, fact] },
      service: { ...original.service, send: '范围内正文发往已选模型', usage: '达到 80,000 tokens 后不再发送新的请求（8 个阅读范围）' },
    })));
    expect(rowsFor('不重新读取所选范围以外的正文')['不会']).toBe('不改稿、导出发布、重读范围外正文。');
    expect(rowsFor('不读允许参考以外的资料')['不会']).toBe('不改稿、导出发布、读参考外资料。');
    expect(rowsFor('不作事实判定')['发送']).toBe('发往模型，达到 80,000 tokens 后不再发送。');
    for (const facts of [
      ['不照抄范例：与范例比较', '不照抄资料库资料：逐份比较', '不交付、不发送：草稿由你修改', '不改评估记录与基线分析', '不读这本书以外的稿件'],
      ['不读所选范围以外的正文', '不在所选段落以外标出发现：只计数', '不给出合规、查重或政策结论'],
    ]) {
      const compact = Object.fromEntries(taskPlanCompactRows(plan({ notDo: { editorial: [...original.notDo.editorial, '不存里程碑版本', ...facts], technical: [] } })));
      expect([...compact['不会']!].length).toBeLessThanOrEqual(36);
    }
  });

  it('labels a usage ceiling as a ceiling, never a prediction, and names what is referred to and what follows the Run', () => {
    const live = plan({
      scope: { ...plan().scope, reference: ['上一份基线分析（第 1 份，读的是 r1）'] },
      service: { ...plan().service, usage: '至多 240,000 tokens（8 个阅读范围）', usageIsCeiling: true, budgetCeiling: '任务运行预算上限：240,000 tokens' },
      participation: { during: '预计无需中途参与', after: '每一类完成后，它的发现立即可以处理' },
    });
    const rows = Object.fromEntries(taskPlanCompactRows(live));
    expect(rows['处理']).toBe('处理任务卡所列范围，参考 1 项材料。');
    expect(rows['发送']).toBe('不发送，达到 240,000 tokens 后不再发送。');
    expect(TASK_PLAN_CEILING_NOTE).toBe('上限，不是预测');
    expect(rows['中途']).toBe('预计无需参与，可随时暂停或取消。');
    for (const kind of TASK_PLAN_KINDS) {
      const candidate = plan({ ...live, kind, service: { ...live.service, send: '范围内正文发往已选模型' } });
      const compact = taskPlanCompactRows(candidate);
      expect(compact).toHaveLength(5);
      setTechnicalLayerVisible(false);
      expect(taskPlanCompactRows(candidate)).toHaveLength(4);
      setTechnicalLayerVisible(true);
      for (const [, sentence] of compact) {
        expect([...sentence].length).toBeLessThanOrEqual(36);
        expect(sentence.match(/[。！？]/gu)).toHaveLength(1);
      }
      expect(taskBarSummary(candidate).length).toBeLessThanOrEqual(40);
    }
  });

  it('names 完整\'s six sections, TASK-030\'s separate regions, and PLAN-012\'s two columns', () => {
    expect(TASK_PLAN_SECTIONS).toEqual(['要做什么 · 会得到什么', '处理哪些内容 · 参考什么', '怎么做', '你会参与的地方', '预计与限制', '会得到 / 不会做']);
    expect(TASK_PLAN_SCOPE_TERMS).toEqual(['要处理', '允许参考', '可能发送', '不会读']);
    expect(TASK_PLAN_SERVICE_TERMS).toEqual(['模型角色', '提供方', '提供方状态', '会发送', '发送内容类别', '用量上限', '所需时间', '预算上限', '账户限额']);
    expect(TASK_PLAN_BOUNDARY_COLUMNS).toEqual(['运行中 AI7 可以自己调整', '这些一变就先停下来问你']);
    expect(TASK_PLAN_DEFAULT_RULE).toBe('设为快速开始默认');
  });

  // Issue #421 (plan slice S75): 设为快速开始默认…'s confirmation, the rule named beside it, and the two quick-start notes.
  it('says what setting the quick-start default means, and what quick start did', () => {
    expect(TASK_PLAN_DEFAULT_RULE_HEADING).toBe('这条默认规则会绑定的内容');
    expect(TASK_PLAN_DEFAULT_RULE_LEAD).toBe('以后用快速开始更新这本书的分析时，AI7 会先准备计划：计划与下面这些一致时直接开始，不再停下来等你确认；有任何不同都会停在计划上，等你看过再开始。规则不会自己开始任何任务。');
    // A writing plan's (S84b): the rule covers every 新建文档 of the Book.
    expect(taskPlanDefaultRuleLead('writing')).toBe('以后在「交付物」的新建衍生稿件里选下面「适用于」这一类衍生稿件、用快速开始起草时，AI7 会先按你写的受众和渠道准备计划：计划与下面这些一致时直接开始，不再停下来等你确认；有任何不同都会停在计划上，等你看过再开始。别的类型各有自己的规则；规则不会自己开始任何任务。');
    expect(taskPlanDefaultRuleLead('baseline-analysis')).toBe(TASK_PLAN_DEFAULT_RULE_LEAD);
    expect(TASK_PLAN_DEFAULT_RULE_FAILED).toBe('无法设为快速开始默认。');
    expect(taskPlanDefaultRuleSet('开始同步 · 第 1 版')).toBe('已设为快速开始默认：开始同步 · 第 1 版');
    const current = { ruleId: 'r', ruleVersionId: 'v', ordinal: 2, name: '开始同步 · 第 2 版' };
    expect(taskPlanDefaultRuleCurrent({ ...current, state: 'active', fromThisPlan: true })).toBe('这本书的默认执行规则：开始同步 · 第 2 版（使用中，由这份计划设定）');
    expect(taskPlanDefaultRuleCurrent({ ...current, state: 'active', fromThisPlan: false })).toBe('这本书的默认执行规则：开始同步 · 第 2 版（使用中）');
    expect(taskPlanDefaultRuleCurrent({ ...current, state: 'deactivated', fromThisPlan: false })).toBe('这本书的默认执行规则：开始同步 · 第 2 版（已停用）');
    setTechnicalLayerVisible(false);
    expect(taskPlanDefaultRuleCurrent({ ...current, state: 'active', fromThisPlan: true })).toBe('这本书的默认规则：开始同步 · 第 2 版 · 使用中 · 由这份计划设定');
    // 0.7.9 wording follow-up: the disclosure under 设为快速开始默认 in ordinary words; developer mode keeps the original.
    expect(taskPlanDefaultRuleHeading()).toBe('设为默认后会沿用哪些设置');
    setTechnicalLayerVisible(true);
    expect(taskPlanDefaultRuleHeading()).toBe(TASK_PLAN_DEFAULT_RULE_HEADING);
    expect(taskPlanQuickStarted('开始同步 · 第 2 版')).toBe('已按默认执行规则「开始同步 · 第 2 版」快速开始');
    expect(TASK_PLAN_VIEW_RULES).toBe('查看规则');
    expect(taskPlanQuickStartFellBack(['离线：这台设备现在没有网络。'])).toBe('快速开始没有开始这项任务：离线：这台设备现在没有网络。');
  });
});

describe('a plan whose key content changed (D8) and the surfaces that raise a Task (D4)', () => {
  it('reads the diff in §10\'s words', () => {
    expect(TASK_PLAN_DRIFT_HEADING).toBe('计划的关键内容已变化');
    expect(TASK_PLAN_DRIFT_COLUMNS).toEqual(['内容', '原计划', '重新确认后', '性质']);
    expect(TASK_PLAN_MATERIALITY_LABELS).toEqual({ material: '关键内容', derived: '随之变化', edited: '你改的' });
  });

  it('names a plan in one line, leaving out an empty part', () => {
    expect(taskPlanSummaryLine(['固定任务', '全书', '任务输入修订版 r2', '不发送任何内容'])).toBe('计划：固定任务 · 全书 · 任务输入修订版 r2 · 不发送任何内容');
    expect(taskPlanSummaryLine(['首次基线分析', '全书', ''])).toBe('计划：首次基线分析 · 全书');
  });

  it('names the card\'s one action 查看计划并开始 while the Task has not been started (S74a A5)', () => {
    expect(TASK_PLAN_OPEN_START).toBe('查看计划并开始');
  });
});

// Issue #420 (plan slice S74a): the authorization bar in the drawer's footer (§6 常驻授权条; V2-UX-AUTH-001 to
// 007, MODEL-008, OFF-009, ADR 0055). Every state is pinned as data: its summary, its statement, its note and
// which actions it offers, each with its reason when it is shown and unavailable.
describe('the authorization bar (S74a)', () => {
  const names = (view: ReturnType<typeof taskBarView>): string[] => view.actions.map((action) => action.name);
  const action = (view: ReturnType<typeof taskBarView>, name: string) => view.actions.find((entry) => entry.name === name);

  it('speaks §6\'s and ADR 0077\'s words: 开始任务 without 授权, the statement, 去设置连接, and the one-slot refusal', () => {
    expect(TASK_BAR_START).toBe('开始任务');
    expect(TASK_BAR_START).not.toContain('授权');
    expect(TASK_BAR_REVISE).toBe('返回修改');
    expect(TASK_BAR_REVISE_REASON).toBe('这类任务的计划不能在这里修改');
    expect(TASK_BAR_SAVE_DRAFT).toBe('保存草稿');
    expect(TASK_BAR_SAVED).toBe('计划已保存，可稍后开始');
    expect(TASK_BAR_STATEMENT).toBe('只是让 AI7 按这份计划做这一次；接受修改建议、批准受控动作、保存里程碑版本、设为发稿版本都仍由你另行决定');
    expect(TASK_BAR_CONNECT).toBe('去设置连接');
    expect(TASK_BAR_RECONFIRM).toBe('重新确认计划');
    expect(TASK_BAR_SLOT_BUSY).toBe('现在不能开始：正在运行的任务结束后再开始');
    expect(TASK_BAR_QUEUED_STATUS).toBe('已记录任务 · 排队中');
    expect(TASK_BAR_RECORDED).toBe('已记录（不派发）');
    expect(TASK_BAR_NOTES).toEqual({
      'record-only': '此任务只记录运行，不会派发',
      'no-route': '这份计划没有可执行的路由：开始任务只记录运行，派发前会被阻止',
      'needs-connection': '模型未连接：这份计划要发送到模型服务，所需的密钥还没有就绪；连接好之后才能开始',
      offline: '离线：这份计划要连到模型服务，而这台设备现在没有网络。联网后开始任务会先记录这次授权，联网后自动开始；在此之前不会发送任何内容',
    });
    expect(TASK_BAR_OUTCOMES).toEqual({ 'fixed-task': '一条运行记录（不派发）', 'baseline-analysis': '一份基线分析', 'review-run': '审阅发现与审阅报告', 'initial-evaluation': '评估报告', 'readers-report': '审稿意见草稿', 'evaluation-rewrite': '按你的修改重新生成的评语（等你采用）', writing: '衍生稿件草稿（打开后处于「起草」阶段）' });
    expect(TASK_BAR_RUN_LINKS).toEqual({ 'fixed-task': '查看运行记录', 'baseline-analysis': '查看运行', 'review-run': '查看审阅', 'initial-evaluation': '查看评估', 'readers-report': '查看评估', 'evaluation-rewrite': '查看评估', writing: '查看交付物' });
  });

  it('sums the plan up in one line: 书 · 范围 · 计划版本 · 模型角色 · 预算上限 · 产出 · 不改稿 (AUTH-001)', () => {
    expect(taskBarSummary(plan())).toBe('产出一份基线分析，不修改稿件。');
    // A kind that keeps no plan versions names none rather than inventing one.
    expect(taskBarSummary(plan({ kind: 'fixed-task', planVersion: null }))).toBe('产出一条运行记录（不派发），不修改稿件。');
    expect(taskBarSummary(plan({ kind: 'review-run', planVersion: null, goal: { ...plan().goal, chips: { ...plan().goal.chips, position: '「第一章」至「第三章」' } } })))
      .toBe('产出审阅发现与审阅报告，不修改稿件。');
  });

  it('offers 开始任务, 返回修改 into the plan\'s editing, and 保存草稿 while the plan can start (AUTH-002, PLAN-011)', () => {
    const view = taskBarView(plan());
    expect(view).toMatchObject({ readiness: 'ready', statement: TASK_BAR_STATEMENT, note: null, status: null });
    expect(names(view)).toEqual(['start', 'revise', 'save-draft']);
    expect(action(view, 'start')).toEqual({ name: 'start', label: '开始任务', tone: 'primary', disabledReason: null });
    expect(action(view, 'revise')?.disabledReason).toBeNull();
    expect(action(view, 'save-draft')?.disabledReason).toBeNull();
  });

  it('says J-03\'s Task is only recorded, and a plan without a route is blocked before dispatch, beside the same start (ADR 0055)', () => {
    const recordOnly = taskBarView(barOf({ readiness: 'record-only' }, { kind: 'fixed-task', planVersion: null, edit: { editable: false, reason: null, lastEdit: null, planEnvelopeDigest: null, budget: null } }));
    expect(recordOnly.note).toBe('此任务只记录运行，不会派发');
    expect(names(recordOnly)).toEqual(['start', 'revise', 'save-draft']);
    // A kind that keeps no plan versions has no editing for 返回修改 to open, and says so.
    expect(action(recordOnly, 'revise')?.disabledReason).toBe('这类任务的计划不能在这里修改');
    expect(action(recordOnly, 'start')?.disabledReason).toBeNull();
    const noRoute = taskBarView(barOf({ readiness: 'no-route' }));
    expect(noRoute.note).toBe(TASK_BAR_NOTES['no-route']);
    expect(action(noRoute, 'start')?.disabledReason).toBeNull();
    setTechnicalLayerVisible(false);
    try {
      const ordinary = taskBarView(barOf({ readiness: 'no-route' }));
      expect(ordinary.note).toBe('当前设置只能记录任务，暂时无法执行。');
      expect(ordinary.actions).toEqual(noRoute.actions);
    } finally { setTechnicalLayerVisible(true); }
  });

  it('says why a plan can never be started, beside a disabled 开始任务, and offers nothing that starts it (Issue #432 re-review)', () => {
    const reason = '这次起草参照的范例已不在本机，不能再开始；可以用「新建文档…」重新准备。';
    const view = taskBarView(barOf({ readiness: 'unavailable', planEnvelopeDigest: null, unavailableReason: reason }));
    expect(names(view)).toEqual(['start']);
    expect(action(view, 'start')?.disabledReason).toBe(reason);
    expect(view.note).toBe(reason);
    expect(view.statement).toBeNull();
    // A plan that names no reason of its own still says it cannot start.
    expect(taskBarView(barOf({ readiness: 'unavailable', planEnvelopeDigest: null })).note).toBe('这份计划不能再开始。');
  });

  it('keeps 开始任务 disabled with the reason and offers 去设置连接 while the model is not connected (MODEL-008)', () => {
    const view = taskBarView(barOf({ readiness: 'needs-connection', needsModelConnection: true, planEnvelopeDigest: null }, { state: { key: 'unconnected', label: '模型未连接' } }));
    expect(names(view)).toEqual(['start', 'connect', 'revise', 'save-draft']);
    expect(action(view, 'start')?.disabledReason).toBe(TASK_BAR_NOTES['needs-connection']);
    expect(action(view, 'connect')).toEqual({ name: 'connect', label: '去设置连接', tone: 'secondary', disabledReason: null });
    expect(view.note).toBe(TASK_BAR_NOTES['needs-connection']);
  });

  it('removes 开始任务 from a changed plan, offering 重新确认计划 when it can be and 查看计划修订 when there is a diff (AUTH-006)', () => {
    const drift = { reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'], entries: [{ field: 'selectedRange', label: '处理范围', prior: '第 1–2 段 · 10 字', proposed: '第 3–4 段 · 20 字', materiality: 'material' as const }], resolution: '重新确认计划后，新的计划版本才能开始。' };
    const reconfirmable = taskBarView(barOf({ readiness: 'changed', planEnvelopeDigest: null, reconfirm: { goal: '重新分析所选范围：绕过所选内容块范围及其重叠闭包的既有模型结果，复用其余兼容单元，追加一个结果集修订版。', update: { mode: 'reanalyze-range', selectedRange: { startPosition: 3, endPosition: 4 } } } }, { drift }));
    expect(names(reconfirmable)).toEqual(['reconfirm-and-start', 'reconfirm-plan', 'view-plan-revision', 'revise', 'save-draft']);
    expect(action(reconfirmable, 'reconfirm-plan')?.label).toBe('重新确认计划');
    expect(action(reconfirmable, 'view-plan-revision')?.label).toBe(TASK_PLAN_DRIFT_VIEW);
    expect(reconfirmable.note).toBe('重新确认计划后，新的计划版本才能开始。');
    // A Review Run has no revision route, and its reasons carry no diff: neither action is offered.
    const review = taskBarView(barOf({ readiness: 'changed', planEnvelopeDigest: null }, { kind: 'review-run', drift: { reasons: ['这次审阅的计划已被之后准备的一次取代；请授权最新的一次。'], entries: [], resolution: '审阅没有计划修订：请在「审阅」里点「返回修改」重新准备这次审阅。' } }));
    expect(names(review)).toEqual(['revise', 'save-draft']);
    expect(review.note).toBe('审阅没有计划修订：请在「审阅」里点「返回修改」重新准备这次审阅。');
    for (const view of [reconfirmable, review]) expect(names(view)).not.toContain('start');
  });

  it('speaks §6\'s words for 离线 and the wait (Issue #502): 联网后开始任务 without 授权, 仅保存任务草稿, and 取消', () => {
    expect(TASK_BAR_START_WHEN_ONLINE).toBe('联网后开始任务');
    expect(TASK_BAR_START_WHEN_ONLINE).not.toContain('授权');
    expect(TASK_BAR_SAVE_DRAFT_ONLY).toBe('仅保存任务草稿');
    expect(TASK_BAR_CANCEL_WAIT).toBe('取消任务');
    expect(TASK_BAR_CANCELLED).toBe('已取消 · 未发送任何内容');
    expect(TASK_BAR_CANCEL_FAILED).toBe('无法取消这项任务。');
    expect(TASK_BAR_WAITING_FOR_CONNECTION).toBe('需要处理模型连接');
    expect(TASK_BAR_WAITING_NOTE).toBe('已记录这次授权。联网、并确认计划没有变化后会自动开始；在此之前不会发送任何内容');
  });

  it('offers 联网后开始任务 beside 仅保存任务草稿 while offline, and no 开始任务 to confuse it with (AUTH-002, OFF-004)', () => {
    const view = taskBarView(barOf({ readiness: 'offline' }, { state: { key: 'offline', label: '离线' } }));
    expect(view).toMatchObject({ readiness: 'offline', statement: TASK_BAR_STATEMENT, note: TASK_BAR_NOTES.offline, status: null });
    expect(names(view)).toEqual(['start-when-online', 'save-draft', 'revise']);
    expect(action(view, 'start-when-online')).toEqual({ name: 'start-when-online', label: '联网后开始任务', tone: 'primary', disabledReason: null });
    // The draft action in OFF-004's words; it still only closes the drawer, so it is the same control.
    expect(action(view, 'save-draft')).toEqual({ name: 'save-draft', label: '仅保存任务草稿', tone: 'secondary', disabledReason: null });
    expect(names(view)).not.toContain('start');
    for (const entry of view.actions) expect(entry.label).not.toContain('授权');
  });

  it('offers a Review Run 联网后开始任务 while offline, as every kind with a plan has it (Issue #760, S74c)', () => {
    const view = taskBarView(barOf(
      { readiness: 'offline', planEnvelopeDigest: null, categoryDigests: [{ categoryId: 'consistency', planEnvelopeDigest: 'd'.repeat(64) }] },
      { kind: 'review-run', planVersion: null, state: { key: 'offline', label: '离线' } },
    ));
    expect(names(view)).toEqual(['start-when-online', 'save-draft', 'revise']);
    expect(view.note).toBe(TASK_BAR_NOTES.offline);
    expect(names(view)).not.toContain('start');
  });

  it('offers 联网后开始任务 for every kind the service can record waiting, and never a dead control (Issue #706, Issue #760)', () => {
    expect(TASK_BAR_OFFLINE_LATER).toBe('离线：这份计划要连到模型服务，而这台设备现在没有网络；联网后再开始');
    // Every kind says whether it waits, and the kinds that do are exactly those with a when-online operation: every kind with a
    // plan and 开始任务, but J-03's fixed Task, which only records and never reaches a model service (ADR 0055).
    expect(Object.keys(TASK_BAR_WAITS_FOR_CONNECTIVITY).sort()).toEqual([...TASK_PLAN_KINDS].sort());
    expect(TASK_PLAN_KINDS.filter((kind) => !TASK_BAR_WAITS_FOR_CONNECTIVITY[kind])).toEqual(['fixed-task']);
    expect(Object.keys(IPC_CHANNELS).filter((channel) => /WhenOnline$/.test(channel))).toEqual(['startBaselineAnalysisWhenOnline', 'startTaskWhenOnline']);
    for (const kind of TASK_PLAN_KINDS) {
      if (kind !== 'fixed-task' && kind !== 'baseline-analysis') expect(TASK_BAR_START_WHEN_ONLINE_OPERATIONS[kind], kind).toBe('startTaskWhenOnline');
    }
    // The bar and the drawer's click read one map (#710 review P3-1): a kind waits exactly when it names an operation, and
    // every operation named is one the service has.
    expect(Object.keys(TASK_BAR_START_WHEN_ONLINE_OPERATIONS).sort()).toEqual([...TASK_PLAN_KINDS].sort());
    for (const kind of TASK_PLAN_KINDS) {
      const operation = TASK_BAR_START_WHEN_ONLINE_OPERATIONS[kind];
      expect(TASK_BAR_WAITS_FOR_CONNECTIVITY[kind], kind).toBe(operation !== null);
      if (operation !== null) expect(Object.keys(IPC_CHANNELS), kind).toContain(operation);
    }
    expect(TASK_BAR_START_WHEN_ONLINE_OPERATIONS['baseline-analysis']).toBe('startBaselineAnalysisWhenOnline');
    for (const kind of TASK_PLAN_KINDS) {
      const view = taskBarView(barOf({ readiness: 'offline' }, { kind, state: { key: 'offline', label: '离线' } }));
      if (TASK_BAR_WAITS_FOR_CONNECTIVITY[kind]) {
        expect(action(view, 'start-when-online')?.disabledReason, kind).toBeNull();
        expect(names(view), kind).not.toContain('start');
        continue;
      }
      // No wait path: no 联网后开始任务, and 开始任务 says why it cannot start, beside 返回修改 and the draft.
      expect(names(view), kind).toEqual(['start', 'revise', 'save-draft']);
      const reason = action(view, 'start')?.disabledReason;
      expect(reason, kind).toBe(TASK_BAR_OFFLINE_LATER);
      expect(view.note, kind).toBe(reason);
      expect(view.statement, kind).toBe(TASK_BAR_STATEMENT);
    }
  });

  it('shows what a waiting Run waits for, its direct 取消, and 去设置连接 only when the connection is what it waits for (AUTH-007, OFF-006, OFF-009, OFF-010)', () => {
    const started = { readiness: 'started' as const, planEnvelopeDigest: null };
    const network = taskBarView(barOf(started, { state: { key: 'waiting', label: '等待网络' } }));
    expect(network).toMatchObject({ readiness: 'started', statement: null, note: TASK_BAR_WAITING_NOTE, status: '等待网络' });
    expect(names(network)).toEqual(['cancel-wait', 'run-link']);
    expect(action(network, 'cancel-wait')).toEqual({ name: 'cancel-wait', label: '取消任务', tone: 'secondary', disabledReason: null });
    const connection = taskBarView(barOf(started, { state: { key: 'waiting', label: TASK_BAR_WAITING_FOR_CONNECTION } }));
    expect(names(connection)).toEqual(['connect', 'cancel-wait', 'run-link']);
    expect(action(connection, 'connect')?.label).toBe('去设置连接');
    for (const label of ['排队中', '正在排队']) {
      const view = taskBarView(barOf(started, { state: { key: 'waiting', label } }));
      expect(view.status).toBe(label);
      expect(names(view)).toEqual(['cancel-wait', 'run-link']);
    }
    // Online with every place taken (Issue #632): the note says what the pill says — it holds no place in the queue.
    const slot = taskBarView(barOf(started, { state: { key: 'waiting', label: TASK_BAR_WAITING_FOR_SLOT } }));
    expect(slot).toMatchObject({ status: '已联网 · 名额已满', note: TASK_BAR_WAITING_SLOT_NOTE });
    expect(names(slot)).toEqual(['cancel-wait', 'run-link']);
    expect(TASK_BAR_WAITING_SLOT_NOTE).toBe('已记录这次授权。已经联网，正在排队：轮到时，AI7 先核对计划再开始，之后开始的任务可能先开始；在此之前不会发送任何内容');
  });

  it('says a start waiting on the governor waits for a place, that nothing has begun, and offers its 取消 (Issue #49, S14; CONC-007)', () => {
    const started = { readiness: 'started' as const, planEnvelopeDigest: null };
    const queued = taskBarView(barOf(started, { state: { key: 'queued', label: '排队中' } }));
    expect(queued).toMatchObject({ readiness: 'started', statement: null, note: TASK_BAR_QUEUED_NOTE, status: '排队中' });
    expect(TASK_BAR_QUEUED_NOTE).toBe('排队中：正在运行的任务结束后，这项任务自动开始；在此之前什么都没有发送，也不产生用量');
    expect(names(queued)).toEqual(['cancel-wait', 'run-link']);
    expect(action(queued, 'cancel-wait')).toEqual({ name: 'cancel-wait', label: '取消任务', tone: 'secondary', disabledReason: null });
    // Never an estimate of how long: CONC-007 forbids one.
    expect(queued.note).not.toMatch(/分钟|秒|预计|第 \d+ 位/u);
    expect(TASK_PLAN_STATE_PILLS.queued).toEqual({ tone: 'progress', shape: 'ring' });
  });

  it('offers a Run under way 暂停, 取消任务 — which only opens its summary — and 改计划重做 with why it waits (Issue #422; AUTH-010, CTRL-001, CTRL-004)', () => {
    expect([TASK_BAR_PAUSE, TASK_BAR_CANCEL_RUN, TASK_BAR_REDO]).toEqual(['暂停', '取消任务', '重新开始…']);
    expect([TASK_BAR_CANCEL_IMPACT_HEADING, TASK_BAR_CANCEL_CONFIRM, TASK_BAR_CANCEL_KEEP]).toEqual(['取消影响摘要', '确认取消任务', '不取消']);
    const runControl = {
      runRecordId: 'run',
      cancelling: false,
      pausing: false,
      cancel: { reason: null, impact: ['停在正在读的第 3 个阅读范围。'] },
      pause: { reason: null },
      resume: null,
      redo: { reason: '先暂停，再重新开始' },
      activity: null,
      executingSince: null,
      update: null,
      continuation: null,
      accountLimit: null, outcomeUnknown: null,
    };
    const running = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'running', label: '运行中' }, runControl }));
    expect(running).toMatchObject({ readiness: 'started', statement: null, note: null, status: '运行中' });
    expect(running.actions).toEqual([
      { name: 'pause', label: '暂停', tone: 'secondary', disabledReason: null },
      // A running Task offers 暂停 and 取消任务 only (Issue #1680): 重新开始… is offered once it has stopped.
      { name: 'cancel-run', label: '取消任务', tone: 'secondary', disabledReason: null },
      { name: 'run-link', label: '查看运行', tone: 'secondary', disabledReason: null },
    ]);
    // Confirmed: 正在取消 and its sentence until the Run has stopped, and nothing more to press (CTRL-005).
    const cancelling = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'cancelling', label: '正在取消' },
      runControl: { ...runControl, cancelling: true, cancel: { reason: '已在取消：正在进行的这一步会被中止，此后不再发送任何内容', impact: [] } },
    }));
    expect(cancelling).toMatchObject({ status: '正在取消', note: TASK_BAR_CANCELLING_NOTE });
    expect(TASK_BAR_CANCELLING_NOTE).toBe('已记下你的取消；正在进行的这一步会被中止，此后不会再发送任何内容');
    expect(names(cancelling)).toEqual(['run-link']);
    // Stopped: 已取消, never 已中断; 改计划重做 beside the way to the Run while it can be made (Issue #422, S76c).
    const stopped = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'cancelled-after-start', label: '已取消' } }));
    expect(stopped).toMatchObject({ statement: null, note: null, status: '已取消' });
    expect(names(stopped)).toEqual(['run-link']);
    const redoable = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'cancelled-after-start', label: '已取消' },
      redo: { summary: [], prepare: { goal: '同步到当前稿件', update: { mode: 'sync-current', selectedRange: null }, redoOf: 'run' } as never },
    }));
    expect(redoable.actions).toEqual([
      { name: 'redo', label: '调整原计划', tone: 'secondary', disabledReason: null },
      { name: 'run-link', label: '查看运行', tone: 'secondary', disabledReason: null },
    ]);
    // 正在暂停 (CTRL-001): its sentence until the Run reaches its boundary, and nothing more to press.
    const pausing = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'pausing', label: '正在暂停' },
      runControl: { ...runControl, pausing: true, cancel: { reason: '正在暂停：正在进行的这一步完成后停下', impact: [] }, pause: { reason: '这项任务现在没有在运行，不能暂停；可以取消它' } },
    }));
    expect(pausing).toMatchObject({ status: '正在暂停', note: TASK_BAR_PAUSING_NOTE });
    expect(TASK_BAR_PAUSING_NOTE).toBe('已记下你的暂停；正在进行的这一步完成后停下，不再开始下一步，结果与用量都会保存');
    expect(names(pausing)).toEqual(['run-link']);
  });

  it('offers a stopped Run 续行 when it can go on, and says why when it cannot (Issue #422, S76b; CONT-014, CONT-015)', () => {
    const stoppedControl = {
      runRecordId: 'run', cancelling: false, pausing: false,
      cancel: { reason: null, impact: ['这项任务已经停下。'] },
      pause: { reason: '这项任务现在没有在运行，不能暂停；可以取消它' },
      resume: { reason: null },
      redo: { reason: null },
      activity: null, executingSince: null,
      continuation: { unitsSettled: 3, unitsTotal: 8, pendingAnswerUnits: [] }, update: null,
      accountLimit: null, outcomeUnknown: null,
    };
    expect(TASK_BAR_RESUME).toBe('继续');
    const paused = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'paused', label: '已暂停' }, runControl: stoppedControl, relaunch: RELAUNCH }));
    expect(paused).toMatchObject({ status: '已暂停', note: '已读完 3 / 8 个阅读范围，结果都已保存；续行时从第 4 个接着读，不重复已读完的部分' });
    expect(paused.actions).toEqual([
      { name: 'resume', label: '继续', tone: 'primary', disabledReason: null },
      { name: 'cancel-run', label: '取消任务', tone: 'secondary', disabledReason: null },
      // 暂停后出现 继续 与 重新开始… (editor-surfaces §6; Issue #1680: from the plan's relaunch).
      { name: 'redo', label: '重新开始…', tone: 'secondary', disabledReason: null },
      { name: 'run-link', label: '查看运行', tone: 'secondary', disabledReason: null },
    ]);
    const blocked = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'resumable', label: '任务已中断 · 可继续' },
      runControl: { ...stoppedControl, resume: { reason: '运行名额已满：正在运行的任务结束后再续行。' } },
    }));
    expect(blocked.status).toBe('任务已中断 · 可继续');
    expect(blocked.actions[0]).toEqual({ name: 'resume', label: '继续', tone: 'primary', disabledReason: '运行名额已满：正在运行的任务结束后再续行。' });
    expect(taskBarContinuationNote(8, 8)).toBe('已读完全部 8 个阅读范围，结果都已保存；续行时只处理尚未完成的步骤，已保存的步骤不会重做');
    // An answer recorded and not yet carried out is handled first; with none, today's words stand (Issue #784).
    expect(taskBarContinuationNote(7, 8, [5])).toBe('已读完 7 / 8 个阅读范围，结果都已保存；续行时先按你的回答处理第 5 个，再继续未完成的部分，不重复已读完的部分');
    expect(taskBarContinuationNote(7, 8, [5, 6])).toContain('先按你的回答处理第 5、6 个，再继续未完成的部分');
    expect(taskBarContinuationNote(3, 8, [])).toBe('已读完 3 / 8 个阅读范围，结果都已保存；续行时从第 4 个接着读，不重复已读完的部分');
    // Kept progress that no longer reads back is never stated as a count.
    expect(taskBarContinuationNote(null, 8)).toBe('已保存的阅读进度无法核对，这次运行不能续行；可以取消它，再重新开始');
  });

  it('shows the reason and time of the previous continuation, with network settings for reachability stops (Issue #1309)', () => {
    const stopped = {
      runRecordId: 'run', cancelling: false, pausing: false,
      stopReason: 'proxy-unreachable' as const, stopAt: '2026-09-23T04:05:06.000Z',
      cancel: { reason: null, impact: [] }, pause: { reason: '不能暂停' }, resume: { reason: null }, redo: { reason: null },
      activity: null, executingSince: null, continuation: { unitsSettled: 3, unitsTotal: 8, pendingAnswerUnits: [] }, update: null,
      accountLimit: null, outcomeUnknown: null,
    };
    const view = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'resumable', label: '任务已中断 · 可继续' }, runControl: stopped }));
    expect(view.note).toContain('上次继续于');
    expect(view.note).toContain('因 代理不可达 停下');
    expect(view.statement).toBe(taskBarResumableStatement('proxy-unreachable'));
    expect(view.status).toBe(taskBarResumableStatus('proxy-unreachable'));
    expect(view.actions[0]).toMatchObject({ name: 'connect', label: '去设置 › 模型服务 › 网络代理' });
    expect(view.actions[1]).toMatchObject({ name: 'resume', label: '继续' });
    const { stopAt: _stopAt, ...firstStopControl } = stopped;
    const firstStop = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'resumable', label: '任务已中断 · 可继续' }, runControl: firstStopControl,
    }));
    expect(firstStop.note).not.toContain('上次继续于');
    expect(taskBarResumeOutcome('proxy-unreachable', true)).toEqual({ message: '继续后仍然 代理不可达；没有发送任何书稿内容', tone: 'error' });
    expect(taskBarResumeOutcome('proxy-unreachable', false)).toEqual({ message: '已继续，从已保存的进度接着读。', tone: 'success' });
  });

  it('states a cancelled wait as cancelled with nothing sent — never as 已中断 — and only links to it (OFF-010, OFF-012)', () => {
    const cancelled = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'cancelled', label: '已取消' } }));
    expect(cancelled).toMatchObject({ statement: null, note: null, status: '已取消 · 未发送任何内容' });
    expect(names(cancelled)).toEqual(['run-link']);
  });

  it('becomes the Run\'s state and the way to its surface once started, offering nothing that would start it again (AUTH-007)', () => {
    const recorded = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { kind: 'fixed-task', planVersion: null, state: { key: 'recorded', label: '已记录 · 未派发' } }));
    expect(recorded).toMatchObject({ readiness: 'started', statement: null, note: null, status: '已记录（不派发）' });
    expect(recorded.actions).toEqual([{ name: 'run-link', label: '查看运行记录', tone: 'secondary', disabledReason: null }]);
    const running = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'running', label: '运行中' } }));
    expect(running.status).toBe('运行中');
    expect(names(running)).toEqual(['run-link']);
    expect(action(running, 'run-link')?.label).toBe('查看运行');
    const review = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { kind: 'review-run', state: { key: 'settled', label: '已完成' } }));
    expect(review.status).toBe('已完成');
    expect(action(review, 'run-link')?.label).toBe('查看审阅');
  });
});

describe('the activity card (Issue #422, AUTH-011)', () => {
  const at = (iso: string): number => Date.parse(iso);
  const activity = {
    unitsTotal: 8,
    unitsSettled: 2,
    currentUnitOrdinal: 3,
    currentUnitStartedAt: '2026-09-24T01:00:30.000Z',
    attemptState: 'awaiting-response' as const,
    completedAttempts: 2,
    longestSettledUnitMs: 20_000,
    stage: 'units' as const,
    lastTransitionAt: '2026-09-24T01:00:00.000Z',
  };

  it('names the phase, the reading range in flight, the time on it and since the Run began, the attempt, the last update and the milestones', () => {
    expect(TASK_PLAN_ACTIVITY_TITLE).toBe('运行动态');
    const rows = taskPlanActivityRows(activity, '2026-09-24T00:59:00.000Z', at('2026-09-24T01:01:05.000Z'));
    expect(rows.map(([term]) => term)).toEqual(['阶段', '当前', '用时', '尝试', '上次更新', '进展']);
    expect(Object.fromEntries(rows)).toMatchObject({
      阶段: '正在逐个阅读范围分析',
      当前: '第 3 个阅读范围（共 8 个）',
      用时: '本步 00:35 · 运行 02:05',
      尝试: '等待模型响应',
      进展: '已读完 2 / 8 个阅读范围 · 已完成模型回合 2 次',
    });
  });

  it('names the range an update Run reads among the whole manuscript, and counts only the ranges it reads again', () => {
    const rows = Object.fromEntries(taskPlanActivityRows({ ...activity, currentUnitOrdinal: 7, unitsTotal: 2, unitsSettled: 1 }, null, at('2026-09-24T01:01:05.000Z'), { manuscriptUnits: 8, reusedUnits: 6 }));
    expect(rows).toMatchObject({
      当前: '第 7 个阅读范围（全书共 8 个，这次重新分析 2 个）',
      进展: '已读完 1 / 2 个阅读范围（只算要重新分析的） · 已完成模型回合 2 次',
    });
    expect(TASK_BAR_CANCELLED_NOTE).toBe('已取消这项任务；此后不会再发送任何内容');
  });

  it('says a Run between two units is between them, and a later step by its own name', () => {
    const between = Object.fromEntries(taskPlanActivityRows({ ...activity, currentUnitOrdinal: null, currentUnitStartedAt: null, attemptState: null }, null, at('2026-09-24T01:01:05.000Z')));
    expect(between).toMatchObject({ 当前: '两个阅读范围之间', 用时: '—', 尝试: '—' });
    const reducing = Object.fromEntries(taskPlanActivityRows({ ...activity, stage: 'cross-unit-reduction', currentUnitOrdinal: null }, null, at('2026-09-24T01:01:05.000Z')));
    expect(reducing['当前']).toBe(reducing['阶段']);
  });

  it('keeps LIVE-003\'s words and judges the step by this Run\'s own longest one', () => {
    expect(TASK_PLAN_ACTIVITY_STALE).toBe('本步骤用时已超过通常水平');
    expect(taskPlanActivityIsStale(activity, at('2026-09-24T01:01:05.000Z'))).toBe(false);
    expect(taskPlanActivityIsStale(activity, at('2026-09-24T01:01:11.000Z'))).toBe(true);
    expect(taskPlanActivityIsStale({ ...activity, currentUnitStartedAt: null }, at('2026-09-24T02:00:00.000Z'))).toBe(false);
    expect(TASK_PLAN_ACTIVITY_UNREPORTED).toBe('任务在上次关闭时未结束，目前没有运行；可以取消后另做一份计划。');
  });

  it('shows every governed unit and starts stale timing at that request admission (#1131)', () => {
    const governed = { ...activity, inFlightUnits: [
      { unitOrdinal: 3, attemptState: 'dispatched' as const, requestState: 'waiting-for-capacity' as const, admittedRequestStartedAt: null },
      { unitOrdinal: 4, attemptState: 'awaiting-response' as const, requestState: 'admitted' as const, admittedRequestStartedAt: '2026-09-24T01:01:00.000Z' },
      { unitOrdinal: 5, attemptState: 'dispatched' as const, requestState: 'between-requests' as const, admittedRequestStartedAt: null },
    ] };
    const rows = Object.fromEntries(taskPlanActivityRows(governed, null, at('2026-09-24T01:01:05.000Z')));
    expect(rows['阅读范围 3']).toBe('等待模型请求名额');
    expect(rows['阅读范围 4']).toBe('等待模型响应 · 本次请求 00:05');
    expect(rows['阅读范围 5']).toBe('正在处理工具或本地步骤');
    expect(taskPlanActivityIsStale(governed, at('2026-09-24T01:01:11.000Z'))).toBe(false);
    expect(taskPlanActivityIsStale(governed, at('2026-09-24T01:01:41.000Z'))).toBe(true);
    expect(taskPlanActivityIsStale({ ...governed, inFlightUnits: [governed.inFlightUnits[0]!] }, at('2026-09-24T02:00:00.000Z'))).toBe(false);
  });
});

// Issue #419 (plan slice S73; editor-surfaces §6 可编辑, V2-UX-PLAN-009, PLAN-011): the editable plan's words, and the
// bar while the editor has edits the plan does not hold yet.
describe('the editable plan (S73)', () => {
  const edit = (overrides: Partial<TaskPlanProjection['edit']> = {}): TaskPlanProjection['edit'] =>
    ({ editable: true, reason: null, lastEdit: null, planEnvelopeDigest: 'a'.repeat(64), budget: { ceiling: 'unset', settable: true, reason: null }, ...overrides });
  const rows = (view: ReturnType<typeof taskBarView>) => view.actions.map((entry) => [entry.name, entry.tone, entry.disabledReason]);

  it('speaks §6 可编辑\'s words, each control named for a reader who does not see its glyph', () => {
    expect(TASK_PLAN_EDIT_TAG).toBe('你改的');
    expect(TASK_PLAN_EDIT_STEP_REMOVED).toBe('不做');
    expect(TASK_PLAN_EDIT_ADAPTATION_WITHDRAWN).toBe('不允许');
    expect(taskPlanEditRemoveStep('核对与抽检')).toBe('去掉这一步：核对与抽检');
    expect(taskPlanEditWithdraw('模型服务暂时出错时，同一个阅读范围安全地再试一次')).toBe('不允许：模型服务暂时出错时，同一个阅读范围安全地再试一次');
    expect(TASK_PLAN_EDIT_RESTORE).toBe('恢复');
    expect(TASK_PLAN_EDIT_STEPS_NOTE).toBe('这项分析的步骤由分析工序决定：可以去掉「核对与抽检」，不能改写、增加或调换顺序。');
    // S76d (Issue #422): the move is offered now, and the note says what it means for the Run.
    expect(TASK_PLAN_EDIT_ASK_FIRST_NOTE).toBe('这一步暂停等你回答，其他部分继续。');
    expect(TASK_PLAN_MATERIALITY_LABELS).toEqual({ material: '关键内容', derived: '随之变化', edited: '你改的' });
    expect(taskPlanEditCount(2)).toBe('你改了 2 处');
    expect(taskPlanEditCountAfterDrift(1)).toBe('你改了 1 处；重新确认计划后再更新计划');
    expect(TASK_BAR_UPDATE_PLAN).toBe('更新计划');
    expect(TASK_BAR_DISCARD_EDITS).toBe('撤销修改');
    expect(TASK_BAR_SAVE_DRAFT_EDITING_REASON).toBe('先更新计划或撤销修改');
  });

  it('puts 保存并开始 where 开始任务 was while edits are pending, beside 仅保存 and 撤销修改, and holds the draft back', () => {
    const view = taskBarView(plan(), 2);
    expect(view).toMatchObject({ readiness: 'ready', statement: null, note: '你改了 2 处', status: null });
    expect(view.actions).toEqual([
      { name: 'update-and-start', label: '保存并开始', tone: 'primary', disabledReason: null },
      { name: 'update-plan', label: '仅保存', tone: 'secondary', disabledReason: null },
      { name: 'discard-edits', label: '撤销修改', tone: 'secondary', disabledReason: null },
      { name: 'save-draft', label: '保存草稿', tone: 'secondary', disabledReason: '先更新计划或撤销修改' },
    ]);
    // The edit sends nothing, so it is the editor's to make offline and without a connection as well; only the start waits.
    const editOnly = [['update-plan', 'primary', null], ['discard-edits', 'secondary', null], ['save-draft', 'secondary', '先更新计划或撤销修改']];
    expect(rows(taskBarView(barOf({ readiness: 'offline' }), 1))).toEqual(editOnly);
    expect(rows(taskBarView(barOf({ readiness: 'needs-connection', needsModelConnection: true, planEnvelopeDigest: null }), 1))).toEqual(editOnly);
    // Nothing pending: the start's bar again.
    expect(taskBarView(plan(), 0).actions.map((entry) => entry.name)).toEqual(['start', 'revise', 'save-draft']);
    // Once the Task has started, no edit is pending and the Run's state is the bar.
    expect(taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'running', label: '运行中' } }), 1).note).toBeNull();
  });

  it('lets 重新确认计划 go first when the key content changed, keeping the edits for the version it writes', () => {
    const reason = '计划的关键内容已变化：先重新确认计划，你的改动会保留';
    const drift = { reasons: ['计划冻结之后，它的关键内容已经变化；原计划不能再开始。'], entries: [{ field: 'selectedRange', label: '处理范围', prior: '第 1–2 段 · 10 字', proposed: '第 3–4 段 · 20 字', materiality: 'material' as const }], resolution: '重新确认计划后，新的计划版本才能开始。' };
    const changed = barOf(
      { readiness: 'changed', planEnvelopeDigest: null, reconfirm: { goal: '重新分析所选范围：绕过所选内容块范围及其重叠闭包的既有模型结果，复用其余兼容单元，追加一个结果集修订版。', update: { mode: 'reanalyze-range', selectedRange: { startPosition: 3, endPosition: 4 } } } },
      { drift, edit: edit({ editable: false, reason }) },
    );
    const view = taskBarView(changed, 1);
    expect(view.note).toBe('你改了 1 处；重新确认计划后再更新计划');
    expect(rows(view)).toEqual([
      ['reconfirm-plan', 'primary', null],
      ['view-plan-revision', 'secondary', null],
      ['update-plan', 'secondary', reason],
      ['discard-edits', 'secondary', null],
      ['save-draft', 'secondary', '先更新计划或撤销修改'],
    ]);
    // With nothing pending, the changed plan's own bar says why 返回修改 does not open the editing now.
    expect(taskBarView(changed).actions.find((entry) => entry.name === 'revise')?.disabledReason).toBe(reason);
  });

  it('records the edit that made the version shown, with its version, its time and each change (PLAN-011)', () => {
    const recordedAt = '2026-09-24T02:05:00.000Z';
    expect(taskPlanLastEdit({
      ordinal: 3,
      recordedAt,
      entries: [
        { field: 'steps.assurance-sampling', label: '步骤 · 核对与抽检', prior: '要做', proposed: '不做', materiality: 'edited' },
        { field: 'adaptations.safe-retry', label: '可以自己调整 · 安全地再试一次', prior: '允许', proposed: '不允许', materiality: 'edited' },
      ],
    })).toBe(`第 3 版由你修改（${localInstantLabel(recordedAt)}）：步骤 · 核对与抽检：要做 → 不做；可以自己调整 · 安全地再试一次：允许 → 不允许`);
  });
});

// Issue #422 (plan slice S76c; V2-UX-AUTH-010, CONT-013): 改计划重做's own words.
describe('改计划重做 (S76c)', () => {
  it('names its summary, its confirmation and the way back, and what the bar says while the Run stops for it', () => {
    expect(TASK_BAR_REDO_HEADING).toBe('重新开始摘要');
    expect(TASK_BAR_REDO_CONFIRM).toBe('确认重新开始');
    expect(TASK_BAR_REDO_KEEP).toBe('收起');
    expect(TASK_BAR_REDOING_NOTE).toBe('已记下重新开始：这次运行正在取消，取消完成后准备新任务');
  });
});

// Issue #51 (plan slice S16a; editor-surfaces §6 ⑤ and 授权后, V2-UX-MODEL-013, MODEL-015 to MODEL-017): 设置上限… in the plan,
// and the bar of a Run the ceiling stopped.
describe('the Run Budget Ceiling in the drawer (S16a)', () => {
  it('speaks §6\'s words for the ceiling and its form', () => {
    expect(TASK_PLAN_BUDGET_NOTE).toBe('用量和费用仍受所选模型服务的账户控制与计费条款约束。');
    expect(TASK_PLAN_BUDGET_SET).toBe('设置上限…');
    expect(TASK_PLAN_BUDGET_REMOVE).toBe('去掉上限');
    expect(TASK_PLAN_BUDGET_INPUT).toBe('用量上限');
    expect(TASK_PLAN_BUDGET_HINT).toBe('这次运行用到这个数目就停下，不再让模型处理；读完的部分会保留。');
    expect(TASK_PLAN_BUDGET_APPLY).toBe('设定');
    expect(TASK_PLAN_BUDGET_CANCEL).toBe('取消');
    expect(TASK_PLAN_BUDGET_INVALID).toBe('请填一个大于 0 的整数。');
    expect(taskPlanBudgetEdited({ kind: 'tokens', maxTotalTokens: 20000 })).toBe('预算上限 20,000 tokens');
    expect(taskPlanBudgetEdited('unset')).toBe('不设用量上限');
  });

  it('takes a whole count of tokens as typed, grouped or not, and nothing else', () => {
    expect(parseBudgetCeiling('5000')).toBe(5000);
    expect(parseBudgetCeiling(' 20,000 ')).toBe(20000);
    expect(parseBudgetCeiling('20，000')).toBe(20000);
    expect(parseBudgetCeiling('1 000 000')).toBe(1_000_000);
    expect(parseBudgetCeiling('999999999999')).toBe(999_999_999_999);
    for (const refused of ['', '0', '-5', '5.5', '05000', '1e4', 'abc', '5000 tokens', '1000000000000']) expect(parseBudgetCeiling(refused)).toBeNull();
  });

  it('shows a Run the ceiling stopped with what it read and used, 调整预算并重做 and 查看部分结果 — no 续行, no 重试', () => {
    const budgetStop = { maxTotalTokens: 5000, usedTokens: 6620, unitsSettled: 4, unitsTotal: 8, launchSetsCeiling: false };
    expect(taskBarBudgetStopNote(budgetStop)).toBe('已读完 4 / 8 个阅读范围，结果都已保留；这次运行用了 6,620 tokens，达到了预算上限 5,000 tokens');
    const redo = { summary: [], prepare: { goal: 'g', update: { mode: 'sync-current', selectedRange: null }, redoOf: 'r' } } as unknown as TaskPlanProjection['redo'];
    const view = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'budget-reached', label: '已停止 · 预算已达上限' }, budgetStop, redo,
    }));
    expect(view.status).toBe('已停止 · 预算已达上限');
    expect(view.note).toBe(taskBarBudgetStopNote(budgetStop));
    expect(view.actions.map((entry) => [entry.name, entry.label, entry.tone, entry.disabledReason])).toEqual([
      ['redo', '调整原计划', 'primary', null],
      ['run-link', TASK_BAR_VIEW_PARTIAL, 'secondary', null],
    ]);
    expect(TASK_BAR_ADJUST_BUDGET_REDO).toBe('重新开始…');
    expect(TASK_BAR_VIEW_PARTIAL).toBe('查看部分结果');
    // Under developer-live the launch sets the ceiling: the plan cannot raise it, so the redo is 改计划重做's, and the note
    // says where a higher ceiling comes from.
    const live = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'budget-reached', label: '已停止 · 预算已达上限' }, budgetStop: { ...budgetStop, launchSetsCeiling: true }, redo,
    }));
    expect(live.note).toBe(`${taskBarBudgetStopNote(budgetStop)}。${TASK_BAR_BUDGET_LAUNCH_NOTE}`);
    expect(TASK_BAR_BUDGET_LAUNCH_NOTE).toBe('预算上限由开发者实时启动参数决定：以更高的 --run-budget-ceiling 重新启动后再重做，新任务才会用新的上限');
    expect(live.actions.map((entry) => [entry.name, entry.label])).toEqual([['redo', '调整原计划'], ['run-link', TASK_BAR_VIEW_PARTIAL]]);
  });
});

// Issue #51 (plan slice S16b; V2-UX-MODEL-018, RUN-012; interaction-spec §702, §1566): the bar of a Run the provider's account
// limit stopped — 处理模型服务 and 续行 once the condition clears, never 任务已中断 · 可继续's words.
describe('模型服务账户限额 in the drawer (S16b)', () => {
  it('offers the way to the model service and 续行, with the provider\'s words and what was kept', () => {
    expect(TASK_BAR_RESOLVE_MODEL_SERVICE).toBe('处理模型服务');
    const condition = 'Provider Account Limit：模型服务账户限额阻止了本次请求。（QUOTA）';
    expect(taskBarAccountLimitNote(4, 3, 8)).toBe('模型服务按账户限额拒绝了第 4 个阅读范围。已读完 3 / 8 个阅读范围，结果都已保存；处理好模型服务、限额解除后点「续行」从第 4 个接着读');
    expect(taskBarAccountLimitNote(null, 8, 8)).toBe('模型服务按账户限额拒绝了之后的归纳或抽样。全部 8 个阅读范围都已读完，结果都已保存；处理好模型服务、限额解除后点「续行」接着做');
    const control = {
      runRecordId: 'run', cancelling: false, pausing: false,
      cancel: { reason: null, impact: ['这项任务已经停下。'] },
      pause: { reason: '这项任务现在没有在运行，不能暂停；可以取消它' },
      resume: { reason: null },
      redo: { reason: null },
      activity: null, executingSince: null,
      continuation: { unitsSettled: 3, unitsTotal: 8, pendingAnswerUnits: [] }, update: null,
      accountLimit: { unitOrdinal: 4, condition }, outcomeUnknown: null,
    };
    const limited = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'account-limit', label: '模型服务账户限额' }, runControl: control, relaunch: RELAUNCH }));
    expect(limited).toMatchObject({ status: '模型服务账户限额', note: taskBarAccountLimitNote(4, 3, 8) });
    expect(limited.actions.map((entry) => [entry.name, entry.label, entry.tone, entry.disabledReason])).toEqual([
      ['connect', '处理模型服务', 'secondary', null],
      ['resume', '继续', 'primary', null],
      ['cancel-run', '取消任务', 'secondary', null],
      ['redo', '重新开始…', 'secondary', null],
      ['run-link', '查看运行', 'secondary', null],
    ]);
    // 续行 still waits for what the service reads — the slot, the connection — and says so.
    const busy = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'account-limit', label: '模型服务账户限额' }, runControl: { ...control, resume: { reason: '运行名额已满：正在运行的任务结束后再续行。' } },
    }));
    expect(busy.actions.find((entry) => entry.name === 'resume')?.disabledReason).toBe('运行名额已满：正在运行的任务结束后再续行。');
  });
});

// Issue #51 (plan slice S16c; V2-UX-CTRL-007, COPY-009, CONT-011, CONT-016; interaction-spec §807, §1036; ADR 0034): the bar of
// a Run stopped on sent requests whose results cannot be known — 查看未确认的部分 first, 取消任务 that keeps what was read, and
// 查看运行 — never 续行 nor 改计划重做 (CONT-011): nothing repeats those ranges' requests until the editor ends this Run.
describe('结果待确认 in the drawer (S16c)', () => {
  const control = {
    runRecordId: 'run', cancelling: false, pausing: false,
    cancel: { reason: null, impact: ['这项任务已经停下。'] },
    pause: { reason: '这项任务现在没有在运行，不能暂停；可以取消它' },
    resume: null,
    redo: { reason: null },
    activity: null, executingSince: null,
    continuation: { unitsSettled: 8, unitsTotal: 8, pendingAnswerUnits: [] }, update: null,
    accountLimit: null, outcomeUnknown: { units: [{ unitOrdinal: 4, attempts: 1 }], stopped: true },
  };

  it('names the unconfirmed ranges and what the editor can do, with no repeat-shaped action', () => {
    expect([TASK_BAR_VIEW_UNCONFIRMED, taskBarUnconfirmedHeading()]).toEqual(['查看未确认的部分', '该单元结果未知']);
    expect(taskBarOutcomeUnknownNote(1, 8, 8)).toBe('1 处回答未传全，处理与计费未知且不会重发，取消后保留其余 7/8 处结果。');
    expect(taskBarOutcomeUnknownNote(1, 8, 8)).not.toMatch(/续行|重做|再次计费/u);
    expect(taskBarUnconfirmedUnit(4, 1)).toBe('第 4 个阅读范围 · 请求已发出 1 次 · 回答没有完整传回');
    const unknown = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'outcome-unknown', label: '结果待确认' }, runControl: control }));
    expect(unknown).toMatchObject({ status: '结果待确认', note: taskBarOutcomeUnknownNote(1, 8, 8) });
    expect(unknown.actions.map((entry) => [entry.name, entry.label, entry.tone, entry.disabledReason])).toEqual([
      ['view-unconfirmed', '查看未确认的部分', 'primary', null],
      ['cancel-run', '取消任务', 'secondary', null],
      ['run-link', '查看运行', 'secondary', null],
    ]);
    // A kept progress that does not read back is never a count.
    const unread = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'outcome-unknown', label: '结果待确认' }, runControl: { ...control, continuation: { unitsSettled: null, unitsTotal: 8, pendingAnswerUnits: [] } },
    }));
    expect(unread.note).toBeNull();
  });

  it('does not claim zero missing results or offer empty details if the old receipt list is missing', () => {
    const unknown = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'outcome-unknown', label: '结果待确认' }, runControl: { ...control, outcomeUnknown: { units: [], stopped: true } },
    }));
    expect(unknown.note).toContain('上次发送的结果待核实');
    expect(unknown.note).not.toContain('0 处');
    expect(unknown.actions.map(entry => entry.name)).toEqual(['cancel-run', 'run-link']);
  });

  it('lets a paused Run that holds an unconfirmed range go on with the others, and say which range it holds', () => {
    const paused = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'paused', label: '已暂停' },
      runControl: { ...control, resume: { reason: null }, continuation: { unitsSettled: 4, unitsTotal: 8, pendingAnswerUnits: [] }, outcomeUnknown: { units: [{ unitOrdinal: 4, attempts: 1 }], stopped: false } },
      relaunch: RELAUNCH,
    }));
    expect(paused.actions.map((entry) => [entry.name, entry.tone])).toEqual([
      ['resume', 'primary'], ['cancel-run', 'secondary'], ['redo', 'secondary'], ['view-unconfirmed', 'secondary'], ['run-link', 'secondary'],
    ]);
  });
});

// Issue #422 (plan slice S76d; CLAR-002, CLAR-004, CLAR-007, INPUT-002 to INPUT-004): the question card's controls, the
// move into 先问你, and what the bar says while questions wait.
describe('Clarification Requests in the drawer (S76d)', () => {
  it('names the card\'s controls and the move', () => {
    expect([TASK_PLAN_CLARIFICATION_HEADING, TASK_PLAN_CLARIFICATION_RECOMMENDED, TASK_PLAN_CLARIFICATION_SUBMIT, TASK_PLAN_CLARIFICATION_DEFER, TASK_PLAN_CLARIFICATION_REOPEN])
      .toEqual(['需要你回答', '推荐', '提交回答', '暂不回答', '回答']);
    expect([TASK_PLAN_CLARIFICATION_SUBMIT_REASON, TASK_PLAN_CLARIFICATION_SUBMITTED, TASK_PLAN_CLARIFICATION_FAILED, TASK_PLAN_CLARIFICATION_RECORD])
      .toEqual(['先选一个回答', '已记下你的回答。', '无法提交回答。', '问过你的问题']);
    expect(TASK_PLAN_EDIT_ADAPTATION_ASK_FIRST).toBe('先问你');
    expect(taskPlanEditAskFirst('模型服务暂时出错时，同一个阅读范围安全地再试一次')).toBe('改成先问你：模型服务暂时出错时，同一个阅读范围安全地再试一次');
    expect(TASK_BAR_AWAITING_ANSWER).toBe('等你回答');
    expect(taskBarQuestionsNote(1)).toBe('有 1 个问题等你回答');
    expect(taskBarAwaitingAnswerNote(7, 8, 1)).toBe('已读完 7 / 8 个阅读范围；1 个问题等你回答，回答后接着做');
    // Answered, and waiting only for the slot another Task holds.
    expect(taskBarAwaitingAnswerNote(7, 8, 0)).toBe('已读完 7 / 8 个阅读范围；你已回答，另一项任务结束后就接着做');
    expect(TASK_PLAN_STATE_PILLS['awaiting-clarification']).toEqual({ tone: 'attention', shape: 'ring' });
  });

  it('shows 等你回答 while the Run waits for its answer, and says so while it reads on', () => {
    const question = { state: 'open' } as never;
    const control = {
      runRecordId: 'run', cancelling: false, pausing: false,
      cancel: { reason: null, impact: [] }, pause: { reason: '这项任务现在没有在运行，不能暂停；可以取消它' }, resume: null, redo: { reason: null },
      activity: null, executingSince: null, continuation: { unitsSettled: 7, unitsTotal: 8, pendingAnswerUnits: [] }, accountLimit: null, outcomeUnknown: null,
    };
    const waiting = taskBarView(plan({
      state: { key: 'awaiting-clarification', label: '任务等待你的说明' },
      start: { ...plan().start, readiness: 'started' },
      runControl: control as never,
      clarifications: [question],
      relaunch: RELAUNCH,
    }));
    expect(waiting).toMatchObject({ status: '等你回答', note: '已读完 7 / 8 个阅读范围；1 个问题等你回答，回答后接着做' });
    expect(waiting.actions.map((action) => [action.name, action.disabledReason])).toEqual([['cancel-run', null], ['redo', null], ['run-link', null]]);
    const reading = taskBarView(plan({
      state: { key: 'running', label: '运行中' },
      start: { ...plan().start, readiness: 'started' },
      runControl: { ...control, pause: { reason: null }, redo: { reason: '先暂停，再重新开始' }, continuation: null } as never,
      clarifications: [question],
    }));
    expect(reading).toMatchObject({ status: '运行中', note: '有 1 个问题等你回答' });
    // A long Run's questions read only in part (Issue #996): open ones come first, so what was read is stated as a floor.
    const page = (shown: number, total: number) => ({ clarifications: { shown, total, nextOrdinal: shown, digest: 'd'.repeat(64) } });
    const paged = taskBarView(plan({
      state: { key: 'awaiting-clarification', label: '任务等待你的说明' },
      start: { ...plan().start, readiness: 'started' },
      runControl: control as never,
      clarifications: [question, question],
      listPages: page(2, 40),
    }));
    expect(paged).toMatchObject({ status: '等你回答', note: '已读完 7 / 8 个阅读范围；至少 2 个问题等你回答，回答后接着做' });
    expect(taskBarView(plan({ state: { key: 'running', label: '运行中' }, start: { ...plan().start, readiness: 'started' },
      runControl: { ...control, pause: { reason: null }, redo: { reason: '先暂停，再重新开始' }, continuation: null } as never,
      clarifications: [question], listPages: page(1, 9) })).note).toBe('至少有 1 个问题等你回答');
    // Once an answered card is among those read, every open one is too: the count is exact again.
    const exact = taskBarView(plan({
      state: { key: 'awaiting-clarification', label: '任务等待你的说明' },
      start: { ...plan().start, readiness: 'started' },
      runControl: control as never,
      clarifications: [question, { state: 'answered' } as never],
      listPages: page(2, 40),
    }));
    expect(exact.note).toBe('已读完 7 / 8 个阅读范围；1 个问题等你回答，回答后接着做');
    // Answered ranges read only in part are counted, never named as though they were all of them.
    expect(taskBarContinuationNote(7, 8, [5, 6], 300)).toBe('已读完 7 / 8 个阅读范围，结果都已保存；续行时先按你的回答处理 300 个阅读范围，再继续未完成的部分，不重复已读完的部分');
    expect(taskBarContinuationNote(7, 8, [5, 6], 2)).toContain('先按你的回答处理第 5、6 个，再继续未完成的部分');
  });
});

// Issue #536 (V2-UX-OFF-008): a Run that waited for the network and whose plan moved meanwhile never ran. Its bar says so in
// the drawer's words, with the drift reason, and offers 重新准备 — a new plan for the same goal and range — never 开始任务.
describe('the drawer\'s bar for a waiting Run whose plan moved', () => {
  it('reads 需要重新确认计划 with what moved, offers 重新准备 and the Run, and keeps 派发前已阻止 for any other block', () => {
    const reason = '需要重新确认计划：处理范围已经变化，这次授权不再对应当前的情况。';
    const reprepare = { reason, prepare: { goal: 'g', update: null } } as unknown as TaskPlanProjection['reprepare'];
    const view = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
      state: { key: 'plan-moved', label: '需要重新确认计划' }, reprepare,
    }));
    expect(view.status).toBe('需要重新确认计划');
    expect(view.note).toBe(taskBarReprepareNote(reason));
    expect(taskBarReprepareNote(reason)).toBe(`${reason}可以另做一份计划。`);
    expect(view.actions.map((entry) => [entry.name, entry.label, entry.tone, entry.disabledReason])).toEqual([
      ['reprepare', TASK_BAR_REPREPARE, 'primary', null],
      ['cancel-wait', TASK_BAR_CANCEL_WAIT, 'secondary', null],
      ['run-link', '查看运行', 'secondary', null],
    ]);
    expect(TASK_BAR_REPREPARE).toBe('另做一份计划');
    // With the plan's relaunch (Issue #1680) the same place is 重新开始…'s launch bar.
    expect(taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'plan-moved', label: '需要重新确认计划' }, reprepare, relaunch: RELAUNCH })).actions.map((entry) => entry.name)).toEqual(['redo', 'cancel-wait', 'run-link']);
    // Its pill is the plan decision's, as 计划已变化's; a Run this launch cannot carry keeps 派发前已阻止's square and its link.
    expect(TASK_PLAN_STATE_PILLS['plan-moved']).toEqual(TASK_PLAN_STATE_PILLS.changed);
    const blocked = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { state: { key: 'blocked', label: '没有开始' } }));
    // A baseline that never started is cancelled in one press (Issue #1680), as a ledger kind's is.
    expect([blocked.status, blocked.actions.map((entry) => entry.name)]).toEqual(['没有开始', ['cancel-wait', 'run-link']]);
  });
});

// Issue #760 (S74c): every other kind waits too, and a plan that moved meanwhile has no 重新准备 in the drawer — its own surface
// prepares it again. The bar says what moved and where, beside the way to that surface, and never 开始任务.
describe('the drawer bar for a waiting Run of every other kind', () => {
  it('reads 需要重新确认计划 with what moved and where its own surface prepares it again', () => {
    const reason = '需要重新确认计划：这一版的评分已经变化，这次授权不再对应当前的情况。';
    for (const [kind, where, link] of [
      ['review-run', '请在「审阅」里新建一次审阅，看过新计划后再开始。', '查看审阅'],
      ['initial-evaluation', '请在「评估」里为评估报告另做一份计划，看过之后再开始。', '查看评估'],
      ['readers-report', '请在「评估」里为审稿意见另做一份计划，看过之后再开始。', '查看评估'],
      ['evaluation-rewrite', '请在「评估」里按现在的评分另做一份重新生成的计划，看过之后再开始。', '查看评估'],
      ['writing', '请在「交付物」的新建衍生稿件 · 写作任务里另做一份计划，看过之后再开始。', '查看交付物'],
    ] as const) {
      expect(TASK_BAR_PLAN_MOVED_ELSEWHERE[kind], kind).toBe(where);
      const view = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, {
        kind, state: { key: 'plan-moved', label: '需要重新确认计划' }, reprepare: null, planMovedReason: reason,
      }));
      // A ledger kind's Run that never started can be cancelled, which takes its item out of 待我处理 (Issue #764).
      const cancellable = kind !== 'review-run';
      expect([view.status, view.note, view.actions.map((entry) => [entry.name, entry.label])], kind)
        .toEqual(['需要重新确认计划', `${reason}${where}${cancellable ? TASK_BAR_BLOCKED_CANCEL_NOTE : ''}`,
          [...(cancellable ? [['cancel-wait', TASK_BAR_CANCEL_WAIT]] : []), ['run-link', link]]]);
    }
    // A plan that carries no reason still says the state, then where.
    const bare = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { kind: 'writing', state: { key: 'plan-moved', label: '需要重新确认计划' }, reprepare: null }));
    expect(bare.note).toBe(`需要重新确认计划。${TASK_BAR_PLAN_MOVED_ELSEWHERE.writing}${TASK_BAR_BLOCKED_CANCEL_NOTE}`);
  });

  it('offers 取消 on a blocked ledger-kind Run that never started, and on no other kind (Issue #764)', () => {
    for (const kind of ['initial-evaluation', 'readers-report', 'evaluation-rewrite', 'writing'] as const) {
      const view = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { kind, state: { key: 'blocked', label: '没有开始' } }));
      expect([view.note, view.actions.map((entry) => entry.name)], kind).toEqual([TASK_BAR_BLOCKED_CANCEL_NOTE, ['cancel-wait', 'run-link']]);
    }
    const review = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { kind: 'review-run', state: { key: 'blocked', label: '没有开始' } }));
    expect(review.actions.map((entry) => entry.name)).not.toContain('cancel-wait');
  });

  it('shows a waiting Run of every kind what it waits for, with its direct 取消 and the way to the Run (OFF-006, OFF-010)', () => {
    for (const kind of ['review-run', 'initial-evaluation', 'readers-report', 'evaluation-rewrite', 'writing'] as const) {
      const view = taskBarView(barOf({ readiness: 'started', planEnvelopeDigest: null }, { kind, state: { key: 'waiting', label: '等待网络' } }));
      expect([view.status, view.note, view.actions.map((entry) => entry.name)], kind).toEqual(['等待网络', TASK_BAR_WAITING_NOTE, ['cancel-wait', 'run-link']]);
    }
  });
});

it('uses the editorial synthesis name for an older unconfirmed category id (#1433 re-review 5)', () => {
  expect(unconfirmedLine({ stage: 'cross-unit-reduction', category: 'run-synthesis' })).toContain('全书审阅统合总结');
  expect(unconfirmedLine({ stage: 'cross-unit-reduction', category: 'run-synthesis' })).not.toContain('run-synthesis');
});
