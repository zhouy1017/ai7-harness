import { runningWork } from './running-work.js';
import { technicalWords, technicalLayerVisible } from './technical-layer.js';
import { serviceGoalWords, serviceWords, stateWords } from './service-wording.js';
import type {
  BookTaskItemProjection,
  GlobalAttentionItemProjection,
  RendererApi,
  RunBudgetCeilingState,
  TaskPlanKind,
  TaskPlanProjection,
  TaskWorkProjection,
  TaskPlanRunControlProjection,
  ResumableStopReason,
  TaskPlanStartReadiness,
  TaskPlanStateKey,
  TaskPlanUnconfirmedProjection,
  UnconfirmedStageId,
} from '../shared/protocol.js';
import { OFFLINE_START_LATER } from '../shared/offline-wording.js';
import { modelEffortWords } from './model-effort-labels.js'; import { taskSkillUsageLines } from './task-skill-usage-labels.js';
import { RUN_BUDGET_CEILING_PATTERN } from '../shared/protocol.js';
import { RUN_LIVENESS_STAGE_LABELS, attemptStateLabel, elapsedLabel, localInstantLabel, runStepIsStale } from './plan-preview-labels.js';
import type { ReviewPill } from './review-labels.js';

/**
 * Every word of the Task Drawer (Issue #418, plan slice S72; editor-surfaces §6 ③, §10 用词,
 * V2-UX-PLAN-001 to 012, TASK-030, TASK-039/040, LAYER-002) that the plan projection does not carry.
 * The projection's own sentences — the goal, the steps, what is sent, what the Run will not do — are
 * shown as they come; these are the words around them: the header, the two modes, the section names, the
 * footer PLAN-007 fixes, and the reasons the actions this slice does not bring yet are unavailable. Since
 * Issue #420 (S74a) they include the authorization bar's (§6 常驻授权条, V2-UX-AUTH-001 to 007): its summary,
 * its statement, and which of its actions each state offers. Pure, so the unit suite pins every string
 * byte for byte.
 */

// ---- the drawer ---------------------------------------------------------------------------------------

export const TASK_DRAWER_TITLE = '任务计划';
/** `← 任务` returns to the Book's 任务 panel (Issue #423, S77a; TASK-044). */
export const TASK_DRAWER_BACK = '← 任务';
export const TASK_DRAWER_BACK_TITLE = '回到这本书的任务';
export const TASK_DRAWER_CLOSE = '关闭';
export const TASK_DRAWER_MODE_GROUP = '计划显示方式';
export const TASK_DRAWER_LOADING = '正在读取任务计划…';
export const TASK_DRAWER_UNAVAILABLE = '无法读取这项任务的计划。';
/** V2-UX-PLAN-007: the plan surface says, whatever else it shows, that the plan itself authorizes nothing. */
export const TASK_DRAWER_FOOTER = '计划说明，不是运行授权';
/**
 * PLAN-007's line as the mode on show reads it (stage re-check, 0.7.9): developer mode keeps the sentence; an ordinary editor is told
 * what a plan is while the Task has not started, and nothing once it has. `null` draws no line.
 */
export function taskDrawerFooter(started: boolean): string | null {
  return technicalLayerVisible ? TASK_DRAWER_FOOTER : started ? null : '这里只是计划；开始任务之后才会运行。';
}
/** The entry each surface that raises a Task offers beside its one-line summary (S72 D4). */
export const TASK_PLAN_OPEN = '查看计划';
/**
 * The same entry while the Task has not been started (S74a A5): the authorization moved off every card
 * into the drawer's bar, so the card's one action now names where the start is.
 */
export const TASK_PLAN_OPEN_START = '查看计划并开始';

/** The two modes (V2-UX-PLAN-010): 精简 by default, remembered per editor. */
export type TaskDrawerMode = 'compact' | 'full';
export const TASK_DRAWER_MODES: Readonly<Record<TaskDrawerMode, string>> = { compact: '精简', full: '完整' };
/** Where the editor's choice of mode is remembered: this renderer's own storage, never a record. */
export const TASK_DRAWER_MODE_KEY = 'ai7.taskDrawer.mode';

/** The mode a stored value names; anything but `full` — nothing stored, storage unavailable — is 精简. */
export function taskDrawerModeOf(stored: string | null): TaskDrawerMode {
  return stored === 'full' ? 'full' : 'compact';
}

/**
 * The central destinations the drawer stays open beside (S72 D3): the manuscript, 工作概览 (which reads
 * `imported` while it still carries an import's completion), ②A and ②B of the Book whose plan it shows.
 * Any other screen closes it.
 */
export const TASK_DRAWER_SCREENS: ReadonlyArray<string> = ['editor', 'book-overview', 'imported', 'book-analysis', 'book-review', 'book-evaluation'];

// ---- the state pill: words and a shape, never colour alone (editor-surfaces §0.3) ---------------------------

export const TASK_PLAN_STATE_PILLS: Readonly<Record<TaskPlanStateKey, ReviewPill>> = {
  ready: { tone: 'neutral', shape: 'ring' },
  changed: { tone: 'attention', shape: 'triangle' },
  unconnected: { tone: 'blocked', shape: 'diamond' },
  recorded: { tone: 'neutral', shape: 'dash' },
  blocked: { tone: 'blocked', shape: 'square' },
  running: { tone: 'progress', shape: 'half' },
  settled: { tone: 'good', shape: 'circle' },
  stopped: { tone: 'blocked', shape: 'square' },
  // Connectivity Wait (Issue #502): 离线 before a start — its own shape among the pre-start states — a Run that
  // waits, hollow beside the half-filled 运行中, and one cancelled while it waited, whose dash says nothing ran and
  // never reads as the square of 已中断 (OFF-012).
  offline: { tone: 'attention', shape: 'dash' },
  waiting: { tone: 'progress', shape: 'ring' },
  // 等待运行名额 (Issue #49, S14): hollow like every wait before a Run begins.
  queued: { tone: 'progress', shape: 'ring' },
  cancelled: { tone: 'neutral', shape: 'dash' },
  // 取消任务 (Issue #422): 正在取消 is half-filled like 运行中, in attention's tone and its own words, since the Run is
  // still stopping; a Run cancelled after it began reading keeps the dash of every 已取消, never the square of 已中断.
  cancelling: { tone: 'attention', shape: 'half' },
  'cancelled-after-start': { tone: 'neutral', shape: 'dash' },
  // 暂停 and 续行 (Issue #422, S76b): 正在暂停 is half-filled in attention's tone as 正在取消 is; 已暂停 keeps the half
  // shape it stopped with, quietly; 任务已中断 · 可续行 is a ring that asks for the editor.
  pausing: { tone: 'attention', shape: 'half' },
  paused: { tone: 'neutral', shape: 'half' },
  resumable: { tone: 'attention', shape: 'ring' },
  // 任务等待你的说明 (Issue #422, S76d): a ring that asks for the editor, as 可续行's does.
  'awaiting-clarification': { tone: 'attention', shape: 'ring' },
  // 已停止 · 预算已达上限 (Issue #51, S16a): the square of a Run that ended, in attention's tone — the editor decides
  // whether to go on — never the blocked square of 已中断.
  'budget-reached': { tone: 'attention', shape: 'square' },
  // 模型服务账户限额 (Issue #51, S16b): a blocker the model service resolves, in the diamond 模型未连接 has too — never the
  // ring of 任务已中断 · 可续行, which RUN-012 keeps apart.
  'account-limit': { tone: 'blocked', shape: 'diamond' },
  // 结果待确认 (Issue #51, S16c): an outcome to confirm, in the triangle 导入提交结果待确认 has too — never 可续行's ring nor a
  // failure's square.
  'outcome-unknown': { tone: 'attention', shape: 'triangle' },
  // 需要重新确认计划 (Issue #536; OFF-008): the plan moved, as 计划已变化's did — the editor's decision, never 派发前已阻止's square.
  'plan-moved': { tone: 'attention', shape: 'triangle' },
};

// ---- the goal block (S72 D5) ------------------------------------------------------------------------------

/**
 * 修改 returns to the composer (撰写框), which arrives with the 任务 panel; until then it is shown with this reason. The
 * plan itself is edited in 完整 (Issue #419), which 返回修改 opens.
 */
export const TASK_PLAN_EDIT = '修改';
export const TASK_PLAN_EDIT_REASON = '修改任务说法随撰写框提供';

/** The context chips in their order: 书 · 位置 · 已选字数 · 任务输入修订版 · 工序. */
export function taskPlanChips(chips: TaskPlanProjection['goal']['chips']): ReadonlyArray<{ key: string; text: string }> {
  return [
    { key: 'book', text: chips.book },
    { key: 'position', text: chips.position },
    ...(chips.selectedGraphemes === null ? [] : [{ key: 'selected', text: `已选 ${groupedCount(chips.selectedGraphemes)} 字` }]),
    { key: 'revision', text: technicalWords(`任务输入修订版 ${chips.taskInputRevision}`, '基于当前稿件') },
    { key: 'procedure', text: `工序「${chips.procedure}」` },
  ];
}

/** TASK-039/040's one line: preparing the Task saved a revision, so later editing leaves the Task as it is. */
export function taskPlanSavedLine(revisionLabel: string): string {
  return technicalWords(`已为任务保存修订版 ${revisionLabel}，之后的编辑不影响这项任务。`, '基于当前稿件');
}

/** A count with its thousands grouped, the same text on every host. */
export function groupedCount(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}

// ---- 精简 (PLAN-010): one card, four rows (five on the technical layer), and the way to the whole plan ----------

export const TASK_PLAN_COMPACT_TERMS = ['处理', '发送', '会得到', '不会', '中途'] as const;
export const TASK_PLAN_FULL_LINK = '完整计划（6 段）';
/** Ordinary mode names the way from a plan's summary to its whole, without counting its sections (Issue #1527). */
export const TASK_PLAN_FULL_LINK_ORDINARY = '完整计划';
/** The usage figure is a ceiling the Run cannot pass, never a forecast of what it will use. */
export const TASK_PLAN_CEILING_NOTE = '上限，不是预测';

/** What the Run Budget Ceiling the plan froze does, in one clause; `null` when the plan sets none (ADR 0096 §4.2 keeps it visible in ordinary mode). */
export function taskPlanCeilingLine(plan: TaskPlanProjection): string | null {
  // The ceiling's figure, read in the service's words or as serviceWords shows them.
  const ceiling = plan.service.usage.match(/(?:达到|至多) ([\d,]+)/u)?.[1];
  return ceiling === undefined ? null : technicalWords(`达到 ${ceiling} tokens 后不再发送`, '已设用量上限，用到上限时任务会暂停');
}

/**
 * The rows of 精简, each one line built from the projection's own sentences. 不会 is the technical layer's alone
 * (ADR 0096 §4.2, Issue #1413 cluster 4): ordinary mode reads 处理 · 发送 · 会得到 · 中途.
 */
export function taskPlanCompactRows(plan: TaskPlanProjection): ReadonlyArray<readonly [string, string]> {
  plan = taskPlanWording(plan);
  const references = plan.listPages?.['scope.reference']?.total ?? plan.scope.reference.length;
  const sends = !plan.service.send.includes('不发送') && !plan.service.send.includes('不会发送');
  const usage = taskPlanCeilingLine(plan) ?? (sends ? '按用量计费，未设预算上限' : '无模型用量');
  const nonEffects = plan.notDo.editorial.map((fact) => fact.split('：')[0]!
    .replace(/^不会开始运行（只记录）$/u, '不运行').replace('不会直接修改稿件', '不改稿')
    .replace('不导出或发布', '不导出发布').replace('不存里程碑版本', '不存里程碑')
    .replace('不替你打分', '不代评分').replace('不评风险项', '不评风险').replace('不联网检索', '不联网')
    .replace('不读这本书以外的内容', '不读书外内容').replace('不读这本书以外的稿件', '不读书外稿')
    .replace('不读允许参考以外的资料', '不读参考外资料')
    .replace(/^不重新读取.+以外的正文$/u, '不重读范围外正文').replace(/^不读.+以外的正文$/u, '不读范围外正文')
    .replace('不照抄范例', '不抄范例').replace('不照抄资料库资料', '不抄资料')
    .replace('不改评估记录与基线分析', '不改评估分析').replace('不改评估记录', '不改评估')
    .replace('不自动写入评估', '不自动记评估').replace('不改分数', '不改分').replace('不写营销要点', '不写营销')
    .replace('不选结论，不评风险', '不定论评风险').replace('不交付、不发送', '不交付发送')
    .replace(/^不在所选段落以外标出发现.*$/u, '不标选段外发现').replace('不给出合规、查重或政策结论', '不判合规查重政策')
    .replace(/^不/u, '')).join('、').replace('抄范例、抄资料', '抄范例资料');
  return [
    ['处理', references === 0 ? '只处理任务卡所列范围，不参考其他材料。' : `处理任务卡所列范围，参考 ${references} 项材料。`],
    ['发送', technicalLayerVisible ? `${sends ? '发往模型，' : '不发送，'}${usage}。` : sends ? '发往本次选择的模型。' : '只在本机处理。'],
    ...(plan.estimate === undefined ? [] : [['预计', plan.estimate.sentence] as const]),
    ['会得到', `${TASK_BAR_OUTCOMES[plan.kind]}。`],
    ...(technicalLayerVisible ? [['不会', `不${nonEffects}。`] as const] : []),
    ['中途', plan.kind === 'fixed-task' ? '只记录本次授权，无需中途参与。' : plan.participation.during === '预计无需中途参与' ? '预计无需参与，可随时暂停或取消。' : '需你决定时先询问，可随时暂停或取消。'],
  ];
}

/** Select composed metadata without interpreting any source sentence, title or quote. */
export function taskPlanWording(plan: TaskPlanProjection): TaskPlanProjection {
  if (technicalLayerVisible) return plan;
  const words = (parts: ReadonlyArray<string | { technical: string }> | undefined, fallback: string): string =>
    parts === undefined ? fallback : parts.map((part) => typeof part === 'string' ? part : technicalWords(part.technical)).join('');
  // The service's own sentences of the plan, field by field, read in the table's words where they are shown (Issue #1531,
  // review N1): a sentence without a rule, a title, the editor's goal or note and a model's words are shown as they are.
  // The state's label is never reworded here: the bar decides by it and rewords it where it shows it (review N2).
  const reason = <T extends { reason: string | null } | null>(entry: T): T => (entry === null ? entry : { ...entry, reason: serviceWords(entry.reason) });
  const all = (list: ReadonlyArray<string>): string[] => list.map((line) => serviceWords(line));
  return { ...plan, goal: { ...plan.goal, sentence: serviceGoalWords(words(plan.wording?.goal, plan.goal.sentence)),
    chips: { ...plan.goal.chips, procedure: words(plan.wording?.procedure, plan.goal.chips.procedure) } },
    ...(plan.runOutcome === undefined ? {} : { runOutcome: { ...plan.runOutcome, reason: serviceWords(plan.runOutcome.reason) } }),
    scope: { ...plan.scope, process: serviceWords(plan.scope.process),
      reference: plan.wording?.reference?.map((parts) => serviceWords(words(parts, ''))) ?? all(plan.scope.reference),
      send: modelEffortWords(serviceWords(words(plan.wording?.scopeSend, plan.scope.send))) },
    steps: plan.steps.map((step) => ({ ...step, label: serviceWords(step.label), result: serviceWords(step.result) })),
    participation: { during: serviceWords(plan.participation.during), after: serviceWords(plan.participation.after) },
    service: { ...plan.service, send: modelEffortWords(serviceWords(words(plan.wording?.serviceSend, plan.service.send))), usage: serviceWords(plan.service.usage),
      budgetCeiling: serviceWords(plan.service.budgetCeiling) },
    outcomes: plan.wording?.outcomes?.map((parts) => words(parts, '')) ?? all(plan.outcomes),
    notDo: { ...plan.notDo, editorial: all(plan.notDo.editorial) },
    drift: plan.drift === null ? null : { ...plan.drift, reasons: all(plan.drift.reasons), resolution: serviceWords(plan.drift.resolution) },
    edit: plan.edit.lastEdit === null ? plan.edit : { ...plan.edit, lastEdit: { ...plan.edit.lastEdit,
      entries: plan.edit.lastEdit.entries.map((entry) => ({ ...entry, label: serviceWords(entry.label) })) } },
    runControl: plan.runControl === null ? null : { ...plan.runControl, cancel: { ...reason(plan.runControl.cancel), impact: all(plan.runControl.cancel.impact) },
      pause: reason(plan.runControl.pause), resume: reason(plan.runControl.resume), redo: reason(plan.runControl.redo) },
    redo: plan.redo === null ? null : { ...plan.redo, summary: all(plan.redo.summary) },
    resend: plan.resend === null ? null : { ...plan.resend, statement: serviceWords(plan.resend.statement) },
    reprepare: plan.reprepare === null ? null : { ...plan.reprepare, reason: serviceWords(plan.reprepare.reason) },
    ...(plan.planMovedReason === undefined ? {} : { planMovedReason: serviceWords(plan.planMovedReason) }),
    // A product question's words are the service's; a model's question and options, the editor's note and the recorded
    // answer are their authors' words and are never reworded.
    clarifications: plan.clarifications.map((asked) => ({ ...asked,
      ...(asked.origin === 'model' ? {} : { question: serviceWords(asked.question) }),
      why: serviceWords(asked.why), detail: serviceWords(asked.detail), scope: serviceWords(asked.scope), after: serviceWords(asked.after),
      // The editor's answer is theirs, the model's options are the model's: only the service's consequence of one is reworded (review B1 d, c).
      answerable: { ...asked.answerable, reason: serviceWords(asked.answerable.reason) },
      options: asked.options.map((option) => option.id.startsWith('model-option') ? { ...option, consequence: serviceWords(option.consequence) }
        : { ...option, label: serviceWords(option.label), consequence: serviceWords(option.consequence), recommended: serviceWords(option.recommended) }) })) };
}

// ---- 完整 (PLAN-002): the six sections, the two columns, the technical layer ---------------------------------

export const TASK_PLAN_SECTIONS = ['要做什么 · 会得到什么', '处理哪些内容 · 参考什么', '怎么做', '你会参与的地方', '预计与限制', '会得到 / 不会做'] as const;
export const TASK_PLAN_GOAL_TERMS = ['做什么', '会得到'] as const;
/** TASK-030: what is processed, what may be referred to and what may be sent are never one control. */
export const TASK_PLAN_SCOPE_TERMS = ['要处理', '允许参考', '可能发送', '不会读'] as const;
export const TASK_PLAN_NO_REFERENCE = '不参考其他材料';
export const TASK_PLAN_SERVICE_TERMS = ['模型角色', '提供方', '提供方状态', '会发送', '发送内容类别', '用量上限', '所需时间', '预算上限', '账户限额'] as const;
export const TASK_PLAN_RESULT_TERMS = ['可能产生', '不会做'] as const;
export const TASK_PLAN_AFTERWARDS = '结束后';
/** PLAN-012's two columns. */
export const TASK_PLAN_BOUNDARY_COLUMNS = ['运行中 AI7 可以自己调整', '这些一变就先停下来问你'] as const;
export const TASK_PLAN_NO_ADAPTATION = '无';
export const TASK_PLAN_LOCKED = '固定';
export const TASK_PLAN_LOCKED_NOTE = '标「固定」的由授权规则固定，不能改成运行中自己调整。';
/**
 * `设为快速开始默认…` is its own action (AUTH-009, TASK-019; Issue #421): it sets the Book's 默认执行规则 from the plan
 * on show, after a confirmation that lists what the rule binds. Starting a Task never sets one.
 */
export const TASK_PLAN_DEFAULT_RULE = '设为快速开始默认';
export const TASK_PLAN_DEFAULT_RULE_HEADING = '这条默认规则会绑定的内容';
/** The disclosure under 设为快速开始默认, in the words of the mode on show. */
export const taskPlanDefaultRuleHeading = (): string => technicalWords(TASK_PLAN_DEFAULT_RULE_HEADING, '设为默认后会沿用哪些设置');
/** What setting the rule means, above the rows it binds: a rule never starts anything by itself (TASK-028). */
export const TASK_PLAN_DEFAULT_RULE_LEAD =
  '以后用快速开始更新这本书的分析时，AI7 会先准备计划：计划与下面这些一致时直接开始，不再停下来等你确认；有任何不同都会停在计划上，等你看过再开始。规则不会自己开始任何任务。';
/**
 * The same for a writing plan (Issue #432, S84b): the rule covers only the one house type the rows' 「适用于」 names (#701 re-review
 * P2-1); the audience and channel are each Task's own, and every other type has its own rule.
 */
export const TASK_PLAN_WRITING_DEFAULT_RULE_LEAD =
  '以后在「交付物」的新建衍生稿件里选下面「适用于」这一类衍生稿件、用快速开始起草时，AI7 会先按你写的受众和渠道准备计划：计划与下面这些一致时直接开始，不再停下来等你确认；有任何不同都会停在计划上，等你看过再开始。别的类型各有自己的规则；规则不会自己开始任何任务。';
export function taskPlanDefaultRuleLead(kind: TaskPlanProjection['kind']): string {
  if (kind === 'review-run') return '以后对这本书选择相同的审阅类别并点快速开始时，AI7 会先准备计划：与下面这些一致时直接开始，有任何不同都停在计划上，等你看过再开始。规则不会自己开始任何任务。';
  return kind === 'writing' ? TASK_PLAN_WRITING_DEFAULT_RULE_LEAD : TASK_PLAN_DEFAULT_RULE_LEAD;
}
export const TASK_PLAN_DEFAULT_RULE_FAILED = '无法设为快速开始默认。';
export function taskPlanDefaultRuleSet(name: string): string {
  return `已设为快速开始默认：${name}`;
}
/** The Book's rule for this plan's pattern, beside the action. */
export function taskPlanDefaultRuleCurrent(current: NonNullable<TaskPlanProjection['defaultRule']['current']>): string {
  if (current.state === 'deactivated') return technicalWords(`这本书的默认执行规则：${current.name}（已停用）`, `这本书的默认规则：${current.name} · 已停用`);
  return technicalWords(`这本书的默认执行规则：${current.name}（使用中${current.fromThisPlan ? '，由这份计划设定' : ''}）`, `这本书的默认规则：${current.name} · 使用中${current.fromThisPlan ? ' · 由这份计划设定' : ''}`);
}
/** 快速开始后 (S75 D5): the quiet notice on a Task quick start started, and the way to the rule. */
export function taskPlanQuickStarted(name: string): string {
  return `已按默认执行规则「${name}」快速开始`;
}
export const TASK_PLAN_VIEW_RULES = '查看规则';
/** A quick start that stopped at the plan (TASK-026): the reason, beside the bar's actions. */
export function taskPlanQuickStartFellBack(reasons: ReadonlyArray<string>): string {
  return `快速开始没有开始这项任务：${reasons.join('')}`;
}
/** The heading of the engineer's 不会做 inside 查看技术详情 (editor-surfaces §10). */
export const TASK_PLAN_TECHNICAL_NOT_DO = '技术性的不会做';

// ---- the plan's key content changed (S72 D8) --------------------------------------------------------------

export const TASK_PLAN_DRIFT_HEADING = '计划的关键内容已变化';
export const TASK_PLAN_DRIFT_VIEW = '查看计划修订';
export const TASK_PLAN_DRIFT_COLUMNS = ['内容', '原计划', '重新确认后', '性质'] as const;
/** §10: 物质字段 / 派生后果 read 关键内容 / 随之变化; the editor's own edit reads 你改的 (Issue #419). */
export const TASK_PLAN_MATERIALITY_LABELS = { material: '关键内容', derived: '随之变化', edited: '你改的' } as const satisfies Record<'material' | 'derived' | 'edited', string>;

// ---- the editable plan (Issue #419, plan slice S73; §6 可编辑, V2-UX-PLAN-011) -------------------------------------

/** The editor's own mark on each item they changed, and on the plan's changes. */
export const TASK_PLAN_EDIT_TAG = '你改的';
/** What a step left out, and an adaptation withdrawn, read as — beside the tag. */
export const TASK_PLAN_EDIT_STEP_REMOVED = '不做';
export const TASK_PLAN_EDIT_ADAPTATION_WITHDRAWN = '不允许';
/** `×` is the control's glyph; what it does is its name, for a reader who does not see it. */
export function taskPlanEditRemoveStep(label: string): string {
  return `去掉这一步：${label}`;
}
export function taskPlanEditWithdraw(label: string): string {
  return `不允许：${label}`;
}
export const TASK_PLAN_EDIT_RESTORE = '恢复';
/** Why the rest of the steps take no edit: the analysis's steps are its procedure. */
export const TASK_PLAN_EDIT_STEPS_NOTE = '这项分析的步骤由分析工序决定：可以去掉「核对与抽检」，不能改写、增加或调换顺序。';
/**
 * 先问你 (Issue #422, S76d; PLAN-011, PLAN-012): an adaptation moved into the right column. The Run asks the editor
 * before it makes it, in a Clarification Request, and only the step that waits for the answer stops.
 */
export const TASK_PLAN_EDIT_ASK_FIRST_NOTE = '这一步暂停等你回答，其他部分继续。';
export const TASK_PLAN_EDIT_ADAPTATION_ASK_FIRST = '先问你';
/** The move's control, named for what it does. */
export function taskPlanEditAskFirst(label: string): string {
  return `改成先问你：${label}`;
}
// ---- 证据保证级别 (Issue #901; EASSURE-001, EASSURE-008, EASSURE-013) --------------------------------------------------------

/** The selector's words: what a level is and is not, said beside the three options of a 事实核查 Task's plan. */
export const TASK_PLAN_ASSURANCE_HEADING = '核查力度';
export const TASK_PLAN_ASSURANCE_NOTE = '级别决定核查深度，开始时未联网会自动改为快速整理并在结果中说明。';
export function taskPlanAssuranceEdited(label: string): string {
  return `改成${label}`;
}

// ---- 设置上限… (Issue #51, plan slice S16a; §6 ⑤, V2-UX-MODEL-013, MODEL-015) ----------------------------------------

/** MODEL-013: what the ceiling — set or not — leaves to the model service's own account. */
export const TASK_PLAN_BUDGET_NOTE = '用量和费用仍受所选模型服务的账户控制与计费条款约束。';
export const TASK_PLAN_BUDGET_SET = '设置上限…';
export const TASK_PLAN_BUDGET_REMOVE = '去掉上限';
export const TASK_PLAN_BUDGET_INPUT = '用量上限';
export const TASK_PLAN_BUDGET_HINT = '这次运行用到这个数目就停下，不再让模型处理；读完的部分会保留。';
export const TASK_PLAN_BUDGET_APPLY = '设定';
export const TASK_PLAN_BUDGET_CANCEL = '取消';
export const TASK_PLAN_BUDGET_INVALID = '请填一个大于 0 的整数。';
/** The editor's ceiling not yet made the plan, beside 你改的. */
export function taskPlanBudgetEdited(ceiling: RunBudgetCeilingState): string {
  return ceiling === 'unset' ? '不设用量上限' : technicalWords(`预算上限 ${groupedCount(ceiling.maxTotalTokens)} tokens`, `用量上限 ${groupedCount(ceiling.maxTotalTokens)}`);
}
/** A ceiling as the editor typed it — digits, grouped or not — or `null` when it is not a whole count from 1 up. */
export function parseBudgetCeiling(text: string): number | null {
  const digits = text.trim().replace(/[,，\s]/gu, '');
  return RUN_BUDGET_CEILING_PATTERN.test(digits) ? Number(digits) : null;
}

/** PLAN-011's count of what the editor changed and has not yet made the plan. */
export function taskPlanEditCount(count: number): string {
  return `你改了 ${count} 处`;
}
/** With a key-content change pending, the edits wait for the version 重新确认计划 writes. */
export function taskPlanEditCountAfterDrift(count: number): string {
  return `你改了 ${count} 处；重新确认计划后再更新计划`;
}
/** The edit that made the version shown, with its time (PLAN-011: recorded with actor and time). */
export function taskPlanLastEdit(edit: NonNullable<TaskPlanProjection['edit']['lastEdit']>): string {
  const changes = edit.entries.map((entry) => `${entry.label}：${entry.prior} → ${entry.proposed}`).join('；');
  return technicalWords(`第 ${edit.ordinal} 版由你修改（${localInstantLabel(edit.recordedAt)}）：${changes}`, `你修改了计划 · ${localInstantLabel(edit.recordedAt)}：${changes}`);
}

// ---- the authorization bar (Issue #420, S74a; §6 常驻授权条, V2-UX-AUTH-001 to 007, §10) --------------------

/** AUTH-002 as ADR 0077 revised it: the one start action; the word 授权 is never on the button. */
export const TASK_BAR_START = '开始任务';
/**
 * 返回修改 opens the plan's editing — 完整, focused on the first thing that can change (Issue #419). A plan that takes no
 * edit says why; a kind that keeps no plan versions says this.
 */
export const TASK_BAR_REVISE = '返回修改';
export const TASK_BAR_REVISE_REASON = '这类任务的计划不能在这里修改';
/** PLAN-011: with edits pending, 更新计划 takes the start's place; 撤销修改 lets them go. */
export const TASK_BAR_UPDATE_PLAN = '更新计划';
/** 保存并开始 (Issue #1431 item 40): the edited plan becomes its next version and starts in one click; 仅保存 stays a choice. */
export const TASK_BAR_UPDATE_AND_START = '保存并开始';
export const TASK_BAR_UPDATE_ONLY = '仅保存';
export const TASK_BAR_DISCARD_EDITS = '撤销修改';
/** 保存草稿 would leave the edits unsaved while saying the plan is saved. */
export const TASK_BAR_SAVE_DRAFT_EDITING_REASON = '先更新计划或撤销修改';
export const TASK_BAR_UPDATE_FAILED = '无法更新计划。';
/** 保存草稿 closes the drawer and writes nothing: the prepared plan is already a durable record. */
export const TASK_BAR_SAVE_DRAFT = '保存草稿';
export const TASK_BAR_SAVED = '计划已保存，可稍后开始';
/** AUTH-003 as ADR 0077 revised it: what starting decides, and everything it leaves to the editor. */
export const TASK_BAR_STATEMENT = '只是让 AI7 按这份计划做这一次；接受修改建议、批准受控动作、保存里程碑版本、设为发稿版本都仍由你另行决定';
export const TASK_BAR_PRODUCTION_STATEMENT = '仅执行本次计划，改稿、受控动作、里程碑与发稿另行决定。';
/** §10: 凭据引用 readiness missing reads 未连接 · 缺少凭据 → 去设置连接, never 设置模型服务. */
export const TASK_BAR_CONNECT = '去设置连接';
/** Network remediation for a Run stopped by an unreachable proxy or model service. */
export const TASK_BAR_PROXY_SETTINGS = '去设置 › 模型服务 › 网络代理';
export const RESUMABLE_STOP_REASON_LABELS: Readonly<Record<ResumableStopReason, string>> = {
  'proxy-unreachable': '代理不可达',
  'model-service-unreachable': '模型服务不可达',
  'outcome-unknown': '结果待确认',
  shutdown: 'AI7 关闭时正在运行',
};
export function resumableStopReasonLabel(reason: ResumableStopReason): string {
  return RESUMABLE_STOP_REASON_LABELS[reason];
}
export function taskBarResumableStatement(reason: ResumableStopReason): string {
  if (reason === 'proxy-unreachable') return '代理不可达：去 设置 › 模型服务 › 网络代理 检查代理后继续。';
  if (reason === 'model-service-unreachable') return '模型服务不可达：去 设置 › 模型服务 › 网络代理 检查网络或代理后继续。';
  if (reason === 'outcome-unknown') return '结果待确认：这次运行不能继续，请先查看未确认的部分。';
  return 'AI7 关闭时正在运行；已读完的部分都已保存。继续时从下一部分接着读，在此之前不会发送任何内容。';
}
export function taskBarResumableStatus(reason: ResumableStopReason): string {
  return `任务已中断 · ${resumableStopReasonLabel(reason)}`;
}
export const RESTART_PAUSED_REASON = 'AI7 关闭时这项任务还没有做完；已完成的部分都已保存，继续时接着处理，也可以取消它。';
export const RESTART_QUEUED_REASON = 'AI7 关闭时这项任务还在排队，没有开始，也没有发送任何内容。';
export function taskBarRestartStatement(state: TaskPlanProjection['state']): string | null {
  return state.stopReason !== 'shutdown' ? null : state.key === 'paused' ? RESTART_PAUSED_REASON : state.key === 'blocked' ? RESTART_QUEUED_REASON : null;
}
export function taskBarResumeOutcome(reason: ResumableStopReason, repeated: boolean): { message: string; tone: 'success' | 'error' } {
  return repeated
    ? { message: `继续后仍然 ${resumableStopReasonLabel(reason)}；没有发送任何书稿内容`, tone: 'error' }
    : { message: '已继续，从已保存的进度接着读。', tone: 'success' };
}
/** AUTH-006: a plan whose key content changed offers these two, and no start. */
export const TASK_BAR_RECONFIRM = '重新确认计划';
export const TASK_BAR_RECONFIRM_AND_START = '确认新计划并开始';
/**
 * 需要重新确认计划 after Connectivity Wait (Issue #536; OFF-008): the way on for a Run whose plan moved before it could
 * start — a new plan for the same goal and range, which starts only once the editor starts it.
 */
export const TASK_BAR_REPREPARE = '另做一份计划';
export const TASK_BAR_REPREPARE_FAILED = '无法另做一份计划。';
export function taskBarReprepareNote(reason: string, relaunch = false): string {
  return relaunch ? `${reason}「重新开始…」按同样的目标和范围开始一项新任务。` : `${reason}可以另做一份计划。`;
}
/** Every place of the governor taken (S74a A2; Issue #49, S14): a Review Run's approval is refused with this reason. */
export const TASK_BAR_SLOT_BUSY = '现在不能开始：正在运行的任务结束后再开始';
/** 等待运行名额 (Issue #49, S14; CONC-007): the plain reason a start waits on the governor, and that nothing has begun. */
export const TASK_BAR_QUEUED_NOTE = '排队中：正在运行的任务结束后，这项任务自动开始；在此之前什么都没有发送，也不产生用量';
/** The status line of a start that waits for a place (Issue #49, S14): the event — recorded — never that it began. */
export const TASK_BAR_QUEUED_STATUS = '已记录任务 · 排队中';
/** The fallback when a start is refused for a reason the service does not word. */
export const TASK_BAR_START_FAILED = '无法开始这项任务。';
/** J-03's record, as the bar states it once made (§6 AUTH-007: 运行中 / 已记录（不派发）). */
export const TASK_BAR_RECORDED = '已记录（不派发）';
/** §6 离线 (AUTH-002, OFF-004, Issue #502): the deferred start — one activation records the Run, which waits for the network. */
export const TASK_BAR_START_WHEN_ONLINE = '联网后开始任务';
/** §6 离线: the draft action in the words OFF-004 gives it beside 联网后开始任务. Neither of the two is preselected. */
export const TASK_BAR_SAVE_DRAFT_ONLY = '仅保存任务草稿';
/** §6 AUTH-007 `等待网络`（取消）: a waiting Run's one direct control (OFF-010) — nothing ran, so nothing to weigh first. */
export const TASK_BAR_CANCEL_WAIT = '取消任务';
/** A cancelled wait, as the status line states it: nothing was sent. */
export const TASK_BAR_CANCELLED = '已取消 · 未发送任何内容';
/** The sentence beside 取消 on a Run that never started (Issue #764): blocked after it waited, so nothing ran or was sent. */
export const TASK_BAR_BLOCKED_CANCEL_NOTE = '这项任务没有开始，也没有发送任何内容；取消后不再提醒。';
/** A kind whose blocked Run the bar can cancel: a ledger kind's, which no other surface may be able to prepare again (Issue #764). */
function blockedRunCancellable(plan: TaskPlanProjection): boolean {
  return plan.kind === 'initial-evaluation' || plan.kind === 'readers-report' || plan.kind === 'evaluation-rewrite' || plan.kind === 'writing';
}
/** 重新开始… wherever the plan offers a relaunch (Issue #1680), or — without one — the legacy redo it still offers; else nothing. */
function relaunchActions(plan: TaskPlanProjection, tone: TaskBarAction['tone'] = 'secondary'): TaskBarAction[] {
  return plan.relaunch != null ? [{ name: 'redo', label: TASK_BAR_REDO, tone, disabledReason: null }]
    : plan.redo != null ? [{ name: 'redo', label: '调整原计划', tone, disabledReason: null }] : [];
}
/** The fallback when 取消 is refused for a reason the service does not word. */
export const TASK_BAR_CANCEL_FAILED = '无法取消这项任务。';
/** What a waiting Run needs the editor for (OFF-009): the connection, fixed in 设置 — the one wait with an action beside it. */
export const TASK_BAR_WAITING_FOR_CONNECTION = '需要处理模型连接';
/** The sentence beside a waiting Run: recorded, and it starts by itself once it can — never implying it began (OFF-005). */
export const TASK_BAR_WAITING_NOTE = '已记录这次授权。联网、并确认计划没有变化后会自动开始；在此之前不会发送任何内容';
/**
 * Online with every place of the governor taken (Issue #632): the pill and its sentence agree that it holds no place in the
 * capacity queue — a later start may begin first.
 */
export const TASK_BAR_WAITING_FOR_SLOT = '已联网 · 名额已满';
export const TASK_BAR_WAITING_SLOT_NOTE = '已记录这次授权。已经联网，正在排队：轮到时，AI7 先核对计划再开始，之后开始的任务可能先开始；在此之前不会发送任何内容';
/** 空闲时处理 (Issue #1089; ADR 0095 §3): the start choice beside 开始任务, and what a deferred or yielded Run says. */
export const TASK_BAR_START_WHEN_LABEL = '开始时间';
export const TASK_BAR_START_WHEN_OPTIONS: ReadonlyArray<readonly ['now' | 'idle', string]> = [['now', '立即'], ['idle', '空闲时处理']];
export const TASK_BAR_IDLE_RECORDING = '正在记录空闲时处理…';
export const TASK_BAR_IDLE_RECORDED = '已记录授权；等待空闲';
export const TASK_BAR_WAITING_FOR_IDLE = '等待空闲';
export const TASK_BAR_WAITING_IDLE_NOTE = '停下编辑 30 秒且没有编辑操作运行后开始；预算上限不变，可以取消任务';
export const TASK_BAR_YIELDED = '让位给你的任务';
export const TASK_BAR_YIELDED_NOTE = '下次空闲后接着处理；运行授权与预算上限不变';
/** AUTH-010's three controls of a Run under way (Issue #422): 暂停 and 改计划重做 are shown with why they wait. */
export const TASK_BAR_PAUSE = '暂停';
export const TASK_BAR_CANCEL_RUN = '取消任务';
export const TASK_BAR_REDO = '重新开始…';
/**
 * 改计划重做 on a stopped Run (Issue #422, S76c; AUTH-010): its summary says, before anything is recorded, what stops,
 * what is kept and what the new Task does; its confirmation cancels the Run, and the new Task is prepared once it has.
 */
export const TASK_BAR_REDO_HEADING = '重新开始摘要';
export const TASK_BAR_REDO_CONFIRM = '确认重新开始';
export const TASK_BAR_REDO_KEEP = '收起';
/** While the Run stops for the redo, the bar says what comes next. */
export const TASK_BAR_REDOING_NOTE = '已记下重新开始：这次运行正在取消，取消完成后准备新任务';
export const TASK_BAR_REDO_FAILED = '无法重新开始。';
/** CTRL-004: 取消任务 opens this summary inline, and only its confirmation records anything. */
export const TASK_BAR_CANCEL_IMPACT_HEADING = '取消影响摘要';
export const TASK_BAR_CANCEL_CONFIRM = '确认取消任务';
export const TASK_BAR_CANCEL_KEEP = '不取消';
/** The fallback when 取消任务 is refused for a reason the service does not word. */
export const TASK_BAR_CANCEL_RUN_FAILED = '无法取消这项任务。';
/** CTRL-005: what 正在取消 says beside itself until the Run has stopped — never a spinner, never 已取消 early. */
export const TASK_BAR_CANCELLING_NOTE = '已记下你的取消；正在进行的这一步会被中止，此后不会再发送任何内容';
/** 取消任务 of a Run nothing was running — one waiting in the queue, or one AI7 left behind when it closed — settles at once. */
export const TASK_BAR_CANCELLED_NOTE = '已取消这项任务；此后不会再发送任何内容';
/** CTRL-001: what 正在暂停 says until the Run has reached its boundary — never 已暂停 early. */
export const TASK_BAR_PAUSING_NOTE = '已记下你的暂停；正在进行的这一步完成后停下，不再开始下一步，结果与用量都会保存';
/** CONT-015: 续行 continues the same Run from where it stopped, under its own authorization. */
export const TASK_BAR_RESUME = '继续';
/** The fallbacks when 暂停 or 续行 is refused for a reason the service does not word. */
export const TASK_BAR_PAUSE_FAILED = '无法暂停这项任务。';
export const TASK_BAR_RESUME_FAILED = '无法继续这项任务。';

/**
 * 已停止 · 预算已达上限 (Issue #51, S16a; §6 授权后: `调整预算并重做` / `查看部分结果`; MODEL-016, MODEL-017): the way on is a new
 * Task under a ceiling raised or removed, and the partial results are ②A's to show. No 续行 and no 重试.
 */
export const TASK_BAR_ADJUST_BUDGET_REDO = TASK_BAR_REDO;
/** Under developer-live the launch sets the ceiling (ADR 0070): the plan cannot raise it, so the redo is 改计划重做's. */
export const TASK_BAR_BUDGET_LAUNCH_NOTE = '预算上限由开发者实时启动参数决定：以更高的 --run-budget-ceiling 重新启动后再重做，新任务才会用新的上限';
export const TASK_BAR_VIEW_PARTIAL = '查看部分结果';
export function taskBarBudgetStopNote(stop: NonNullable<TaskPlanProjection['budgetStop']>): string {
  return technicalWords(`已读完 ${stop.unitsSettled} / ${stop.unitsTotal} 个阅读范围，结果都已保留；这次运行用了 ${groupedCount(stop.usedTokens)} tokens，达到了预算上限 ${groupedCount(stop.maxTotalTokens)} tokens`,
    `已读完 ${stop.unitsSettled} / ${stop.unitsTotal} 个部分，结果都已保留；这次运行达到了用量上限`);
}

/**
 * 模型服务账户限额 (Issue #51, S16b; interaction-spec §702, §1566): the way to the model service, and what 续行 does once
 * the provider-side condition clears — never 任务已中断 · 可续行's words.
 */
export const TASK_BAR_RESOLVE_MODEL_SERVICE = '处理模型服务';
export function taskBarAccountLimitNote(unitOrdinal: number | null, unitsSettled: number, unitsTotal: number): string {
  // Developer mode keeps the reading range it counts (review point 6, #1531).
  return unitOrdinal === null
    ? technicalWords(`模型服务按账户限额拒绝了之后的归纳或抽样。全部 ${unitsTotal} 个阅读范围都已读完，结果都已保存；处理好模型服务、限额解除后点「续行」接着做`,
      `模型服务按账户限额拒绝了之后的归纳或抽样。全部 ${unitsTotal} 个部分都已读完，结果都已保存；处理好模型服务、限额解除后点「继续」接着做`)
    : technicalWords(`模型服务按账户限额拒绝了第 ${unitOrdinal} 个阅读范围。已读完 ${unitsSettled} / ${unitsTotal} 个阅读范围，结果都已保存；处理好模型服务、限额解除后点「续行」从第 ${unitOrdinal} 个接着读`,
      `模型服务按账户限额拒绝了第 ${unitOrdinal} 部分。已读完 ${unitsSettled} / ${unitsTotal} 个部分，结果都已保存；处理好模型服务、限额解除后点「继续」从第 ${unitOrdinal} 部分接着读`);
}

/**
 * 结果待确认 (Issue #51, S16c; CTRL-007, COPY-009, CONT-011, CONT-016; interaction-spec §807, §1036; ADR 0034): what is known
 * and what is missing, with 查看未确认的部分 to see which ranges — and no repeat-shaped action: this Run never sends them again.
 */
export const TASK_BAR_VIEW_UNCONFIRMED = '查看未确认的部分';
export const taskBarUnconfirmedHeading = (): string => technicalWords('该单元结果未知', '这部分结果未知');
export function taskBarOutcomeUnknownNote(unconfirmed: number, unitsSettled: number, unitsTotal: number): string {
  return `${unconfirmed} 处回答未传全，处理与计费未知且不会重发，取消后保留其余 ${unitsSettled - unconfirmed}/${unitsTotal} 处结果。`;
}
/** One unconfirmed range in 查看未确认的部分's list: which range, and how often its request was sent. */
export function taskBarUnconfirmedUnit(unitOrdinal: number, attempts: number): string {
  return `${technicalWords(`第 ${unitOrdinal} 个阅读范围`, `正文第 ${unitOrdinal} 部分`)} · 请求已发出 ${attempts} 次 · 回答没有完整传回`;
}

/**
 * 结果待确认 a completed Run left (Issue #757; ATTN-002, NOTIF-004, CTRL-007; interaction-spec §1036): what is known, what is
 * missing, and the editor's determination — 保留为缺口, a Manual Outcome Resolution — never a repeat-shaped action.
 */
export const UNCONFIRMED_TASK_KIND_LABELS: Readonly<Record<TaskPlanKind, string>> = {
  'fixed-task': '固定任务',
  'baseline-analysis': '基线分析',
  'review-run': '审阅',
  'initial-evaluation': '评估报告',
  'readers-report': '审稿意见',
  'evaluation-rewrite': '按我的修改重新生成',
  writing: '写作任务',
};
/** The steps after the reading ranges, in the Run Report's own words. */
export const UNCONFIRMED_STAGE_LABELS: Readonly<Record<UnconfirmedStageId, string>> = {
  get 'cross-unit-reduction'() { return technicalWords('跨单元归纳', '前后比对'); },
  'assurance-sampling': '保证抽样',
  'run-report-reflection': '运行反思',
};
export const UNCONFIRMED_HEADING = '结果待确认';
/** Completed unit gaps have their own state; unknown non-unit stages keep their existing wording. */
export function unconfirmedHeading(listed: TaskPlanUnconfirmedProjection): string {
  return listed.ranges.length > 0 ? taskBarUnconfirmedHeading() : UNCONFIRMED_HEADING;
}
export const UNCONFIRMED_KEEP_AS_GAP = '留作未完成的部分';
export const UNCONFIRMED_KEEP_FAILED = '未能记下这个决定。';
export const UNCONFIRMED_KEPT_NOTE = '已记下：这些部分留作未完成的部分，不再列在待我处理里；没有发送任何内容。';
/** `2 个阅读范围、跨单元归纳`: how many ranges, and which steps. */
export function unconfirmedWhat(ranges: number, steps: ReadonlyArray<UnconfirmedStageId>): string {
  return [...(ranges === 0 ? [] : [`${ranges} 个部分`]), ...steps.map((stage) => UNCONFIRMED_STAGE_LABELS[stage])].join('、');
}
/** What the block says above its list: what is known and what is missing, and what 保留为缺口 does and does not do. */
export function unconfirmedStatement(listed: TaskPlanUnconfirmedProjection, rangesTotal = listed.ranges.length): string {
  return `回答未传全，处理与计费未知，未完成的部分未重发；保留只记确认${rangesTotal > 0 ? '；原文已改不再列出，上次重读失败仍待确认' : ''}。`;
}
/**
 * One line of the list: the category in a Review Run, the range or the step, and that its request was sent. A range counted in a
 * text the Book has moved on from says so: 「第 N 个阅读范围（当时的文字）」.
 */
export function unconfirmedLine(entry: { unitOrdinal?: number; earlierText?: boolean; rereadFailed?: boolean; stage?: UnconfirmedStageId; category: string | null }): string {
  const what = entry.stage !== undefined ? UNCONFIRMED_STAGE_LABELS[entry.stage]
    : `${technicalWords(`第 ${entry.unitOrdinal} 个阅读范围`, `正文第 ${entry.unitOrdinal} 部分`)}${entry.earlierText === true ? '（当时的文字）' : ''}`;
  return `${entry.category === null ? '' : `「${entry.category === 'run-synthesis' ? '全书审阅统合总结' : entry.category}」`}${what} · 请求已发出 · 回答没有完整传回${entry.rereadFailed ? ' · 上次重读未成功' : ''}`;
}

/**
 * A stopped Run's continuation point, as the bar states it beside 续行; `null` when its kept progress no longer reads back.
 * Ranges whose answer the editor gave and nothing has carried out yet are handled first (Issue #784).
 */
export function taskBarContinuationNote(unitsSettled: number | null, unitsTotal: number, pendingAnswerUnits: ReadonlyArray<number> = [],
  pendingTotal = pendingAnswerUnits.length): string {
  if (unitsSettled === null) return technicalWords('已保存的阅读进度无法核对，这次运行不能续行；可以取消它，再重新开始', '已保存的进度无法核对，不能继续；可以取消后重新开始');
  // Ordinary mode says what 继续 does, never the execution chunks it counts (Issue #1431 item 42).
  if (!technicalLayerVisible) {
    if (pendingTotal > 0 && unitsSettled < unitsTotal) return '已完成的部分都已保存；继续时先按你的回答处理，再继续未完成的部分';
    return unitsSettled >= unitsTotal ? '已完成的部分都已保存；继续时只处理尚未完成的步骤' : '继续未完成的部分，已完成的部分不会重做';
  }
  if (pendingTotal > 0 && unitsSettled < unitsTotal) {
    // A list read only in part is counted, never named as though it were all of them (Issue #996).
    return technicalWords(`已读完 ${unitsSettled} / ${unitsTotal} 个阅读范围，结果都已保存；续行时先按你的回答处理${pendingTotal > pendingAnswerUnits.length
      ? ` ${pendingTotal} 个阅读范围` : `第 ${pendingAnswerUnits.join('、')} 个`}，再继续未完成的部分，不重复已读完的部分`);
  }
  return technicalWords(unitsSettled >= unitsTotal
    ? `已读完全部 ${unitsTotal} 个阅读范围，结果都已保存；续行时只处理尚未完成的步骤，已保存的步骤不会重做`
    : `已读完 ${unitsSettled} / ${unitsTotal} 个阅读范围，结果都已保存；续行时从第 ${unitsSettled + 1} 个接着读，不重复已读完的部分`);
}

export function taskBarStopReasonNote(reason: ResumableStopReason, at: string): string {
  return `上次继续于 ${localInstantLabel(at)} 因 ${resumableStopReasonLabel(reason)} 停下`;
}

/**
 * Why a kind with no Connectivity Wait does not start while offline (Issue #706; #714): the shared sentence. Since Issue #760
 * (S74c) every kind with a plan and 开始任务 waits; J-03's fixed Task only records and never reaches a model service, so it is
 * never offline either, and this is the bar's answer only for a kind that might one day be offline without a wait.
 */
export const TASK_BAR_OFFLINE_LATER = OFFLINE_START_LATER;

/** A renderer operation that records a Run Authorization whose Run waits in Connectivity Wait. */
export type StartWhenOnlineOperation = Extract<keyof RendererApi, `${string}WhenOnline`>;

/**
 * The operation each kind's 联网后开始任务 records (Issue #706; #710 review P3-1), or `null` for a kind with no Connectivity
 * Wait. The baseline analysis keeps its own (Issue #502, S74b); every other kind with a plan and 开始任务 — 审阅, AI7 初评,
 * 审稿意见, 按我的评分重写评语 and the 写作任务 — waits through the one operation keyed by kind (Issue #760, S74c). J-03's fixed
 * Task has none: it only ever records and never reaches a model service, so it is never offline (ADR 0055). The bar shows the
 * control, and the drawer's click calls the operation, from this one map, so a kind can never be offered a control its click
 * would drop. A kind is listed here, so a new kind has to say which it is.
 */
export const TASK_BAR_START_WHEN_ONLINE_OPERATIONS: Readonly<Record<TaskPlanKind, StartWhenOnlineOperation | null>> = {
  'fixed-task': null,
  'baseline-analysis': 'startBaselineAnalysisWhenOnline',
  'review-run': 'startTaskWhenOnline',
  'initial-evaluation': 'startTaskWhenOnline',
  'readers-report': 'startTaskWhenOnline',
  'evaluation-rewrite': 'startTaskWhenOnline',
  writing: 'startTaskWhenOnline',
};

/** Which kinds have a Connectivity Wait (Issue #706): those {@link TASK_BAR_START_WHEN_ONLINE_OPERATIONS} names an operation for. */
export const TASK_BAR_WAITS_FOR_CONNECTIVITY: Readonly<Record<TaskPlanKind, boolean>> = Object.fromEntries(
  (Object.keys(TASK_BAR_START_WHEN_ONLINE_OPERATIONS) as TaskPlanKind[]).map((kind) => [kind, TASK_BAR_START_WHEN_ONLINE_OPERATIONS[kind] !== null]),
) as Record<TaskPlanKind, boolean>;

/**
 * 需要重新确认计划 of a kind with no 重新准备 in the drawer (Issue #760, S74c; OFF-008): where its own surface prepares it again,
 * beside what moved. The baseline analysis's bar offers 重新准备 itself (Issue #536).
 */
export const TASK_BAR_PLAN_MOVED_ELSEWHERE: Readonly<Record<TaskPlanKind, string>> = {
  'fixed-task': '请为这项任务另做一份计划，看过之后再开始。',
  'baseline-analysis': '请在「分析」里另做一份计划，看过之后再开始。',
  'review-run': '请在「审阅」里新建一次审阅，看过新计划后再开始。',
  'initial-evaluation': '请在「评估」里为评估报告另做一份计划，看过之后再开始。',
  'readers-report': '请在「评估」里为审稿意见另做一份计划，看过之后再开始。',
  'evaluation-rewrite': '请在「评估」里按现在的评分另做一份重新生成的计划，看过之后再开始。',
  writing: '请在「交付物」的新建衍生稿件 · 写作任务里另做一份计划，看过之后再开始。',
};

/**
 * The one sentence a pre-start state adds beside the actions: J-03's fixed Task is only ever recorded (ADR
 * 0055); a plan without a route is recorded and blocked before dispatch; a route whose model service is not
 * connected cannot start (MODEL-008) — which is the Run's blocker, never a change to the plan (OFF-009).
 */
export const TASK_BAR_NOTES = {
  'record-only': '此任务只记录运行，不会派发',
  'no-route': '这份计划没有可执行的路由：开始任务只记录运行，派发前会被阻止',
  'needs-connection': '模型未连接：这份计划要发送到模型服务，所需的密钥还没有就绪；连接好之后才能开始',
  offline: '离线：这份计划要连到模型服务，而这台设备现在没有网络。联网后开始任务会先记录这次授权，联网后自动开始；在此之前不会发送任何内容',
} as const satisfies Partial<Record<TaskPlanStartReadiness, string>>;
/** Why a plan that can never be started cannot, when its plan names no reason of its own. */
export const TASK_BAR_UNAVAILABLE = '这份计划不能再开始。';

/** What each kind leaves behind, as the summary line names it (§6: 产出). */
export const TASK_BAR_OUTCOMES: Readonly<Record<TaskPlanKind, string>> = {
  'fixed-task': '一条运行记录（不派发）',
  'baseline-analysis': '一份基线分析',
  'review-run': '审阅发现与审阅报告',
  'initial-evaluation': '评估报告',
  'readers-report': '审稿意见草稿',
  'evaluation-rewrite': '按你的修改重新生成的评语（等你采用）',
  writing: '衍生稿件草稿（打开后处于「起草」阶段）',
};

/** Where each kind's Run is followed once it started (AUTH-007): the record's card, ②A or ②B. */
export const TASK_BAR_RUN_LINKS: Readonly<Record<TaskPlanKind, string>> = {
  'fixed-task': '查看运行记录',
  'baseline-analysis': '查看运行',
  'review-run': '查看审阅',
  'initial-evaluation': '查看评估',
  'readers-report': '查看评估',
  'evaluation-rewrite': '查看评估',
  writing: '查看交付物',
};

/** The bar's actions, each by the `data-task-drawer-control` it carries. */
export type TaskBarActionName =
  | 'start'
  | 'update-and-start'
  | 'start-when-online'
  | 'reconfirm-plan'
  | 'reconfirm-and-start'
  | 'view-plan-revision'
  | 'connect'
  | 'revise'
  | 'save-draft'
  | 'update-plan'
  | 'discard-edits'
  | 'cancel-wait'
  | 'pause'
  | 'resume'
  | 'cancel-run'
  | 'redo'
  | 'reprepare'
  | 'view-unconfirmed'
  | 'run-link';

export interface TaskBarAction {
  readonly name: TaskBarActionName;
  readonly label: string;
  readonly tone: 'primary' | 'secondary' | 'quiet';
  /** Why the action is shown and not available, in words beside it; `null` while it is available. */
  readonly disabledReason: string | null;
}

/** The whole bar of one plan as data, so every state is pinned without a DOM. */
export interface TaskBarView {
  readonly readiness: TaskPlanStartReadiness;
  /** AUTH-001's one line: 书 · 范围 · 计划版本 · 模型角色 · 预算上限 · 产出 · 不改稿. */
  readonly summary: string;
  /** AUTH-003's statement while the Task is still to be started; `null` once it has been. */
  readonly statement: string | null;
  /** The sentence a state adds beside its actions; `null` when it adds none. */
  readonly note: string | null;
  /** Once started, the Run's state in the same region (AUTH-007); `null` before. */
  readonly status: string | null;
  readonly actions: ReadonlyArray<TaskBarAction>;
}

/** AUTH-001 and §6: the bar's one summary line, from the plan it states. */
export function taskBarSummary(plan: TaskPlanProjection): string {
  return `产出${TASK_BAR_OUTCOMES[plan.kind]}，不修改稿件。`;
}

const SAVE_DRAFT: TaskBarAction = { name: 'save-draft', label: TASK_BAR_SAVE_DRAFT, tone: 'secondary', disabledReason: null };

/**
 * What the bar offers for one plan (§6 常驻授权条; AUTH-002, AUTH-006, AUTH-007): `开始任务` while the plan can
 * be started — disabled with its reason while the model is not connected, beside `去设置连接`; never while the
 * key content changed, when `重新确认计划` and `查看计划修订` take its place; and once started, the Run's state
 * and the way to its surface instead of any action that starts it again.
 */
// ---- Clarification Requests (Issue #422, plan slice S76d; CLAR-001 to CLAR-007, INPUT-001 to INPUT-004) ---------

/** The card's heading, and the words of its controls (editor-surfaces §6 澄清卡). */
export const TASK_PLAN_CLARIFICATION_HEADING = '需要你回答';
export const TASK_PLAN_CLARIFICATION_RECOMMENDED = '推荐';
export const TASK_PLAN_CLARIFICATION_SUBMIT = '提交回答';
export const TASK_PLAN_CLARIFICATION_DEFER = '暂不回答';
export const TASK_PLAN_CLARIFICATION_REOPEN = '回答';
/** Why 提交回答 waits: a choice is the answer; the note only qualifies it (INPUT-004). */
export const TASK_PLAN_CLARIFICATION_SUBMIT_REASON = '先选一个回答';
export const TASK_PLAN_CLARIFICATION_SUBMITTED = '已记下你的回答。';
export const TASK_PLAN_CLARIFICATION_FAILED = '无法提交回答。';
/** What the Run asked and how it was answered, below the activity card. */
export const TASK_PLAN_CLARIFICATION_RECORD = '问过你的问题';
/** The bar's status while the Run waits for the editor's answer (§6 授权后同一区域变为状态与控制: 等你回答). */
export const TASK_BAR_AWAITING_ANSWER = '等你回答';

/** 暂不回答's quiet line, and the bar's note while questions wait (CLAR-007: quiet, never a repeated dialog). */
export function taskBarQuestionsNote(count: number, more = false): string {
  return `${more ? '至少' : ''}有 ${count} 个问题等你回答`;
}
export function taskBarAwaitingAnswerNote(settled: number, total: number, count: number, more = false): string {
  // Ordinary mode names the wait, not the ranges read (Issue #1431 item 47).
  if (!technicalLayerVisible) return count === 0 ? '已回答，等待继续' : `有 ${more ? '至少 ' : ''}${count} 个问题等你回答，回答后继续`;
  return technicalWords(count === 0
    ? `已读完 ${settled} / ${total} 个阅读范围；你已回答，另一项任务结束后就接着做`
    : `已读完 ${settled} / ${total} 个阅读范围；${more ? '至少 ' : ''}${count} 个问题等你回答，回答后接着做`);
}

/**
 * Open questions come first (Issue #996): a list read only in part whose cards read so far are all open may hold more, so
 * its count is stated as a floor, never as the whole.
 */
function openQuestions(plan: TaskPlanProjection): { count: number; more: boolean } {
  const count = plan.clarifications.filter((card) => card.state === 'open').length;
  return { count, more: plan.listPages?.['clarifications']?.nextOrdinal != null && count === plan.clarifications.length };
}

/** Superseded reviews can still continue or be cancelled. This plan state is the service's canContinue result. */
export function betweenReviewCategories(plan: TaskPlanProjection): boolean {
  return plan.kind === 'review-run' && plan.runControl === null && plan.state.key === 'stopped' && plan.state.label === '中途停止 · 可继续审阅';
}

export function taskBarView(plan: TaskPlanProjection, pendingEdits = 0): TaskBarView {
  const readiness = plan.start.readiness;
  const summary = taskBarSummary(plan);
  const runLink: TaskBarAction = { name: 'run-link', label: TASK_BAR_RUN_LINKS[plan.kind], tone: 'secondary', disabledReason: null };
  // 返回修改 (Issue #419): into the plan's editing when it takes edits, else why it does not.
  const revise: TaskBarAction = {
    name: 'revise',
    label: TASK_BAR_REVISE,
    tone: 'quiet',
    disabledReason: plan.edit.editable ? null : plan.edit.reason ?? TASK_BAR_REVISE_REASON,
  };
  // PLAN-011: edits the editor has not yet made the plan put 更新计划 where the start was, beside 撤销修改, and hold
  // the draft back. With a key-content change pending, 重新确认计划 comes first and the edits wait for its version.
  if (readiness !== 'started' && pendingEdits > 0) {
    const drifted = readiness === 'changed';
    return {
      readiness,
      summary,
      statement: null,
      note: drifted ? taskPlanEditCountAfterDrift(pendingEdits) : taskPlanEditCount(pendingEdits),
      status: null,
      actions: [
        ...(drifted && plan.start.reconfirm !== null ? [{ name: 'reconfirm-plan', label: TASK_BAR_RECONFIRM, tone: 'primary', disabledReason: null } as const] : []),
        ...(drifted && plan.drift !== null && plan.drift.entries.length > 0
          ? [{ name: 'view-plan-revision', label: TASK_PLAN_DRIFT_VIEW, tone: 'secondary', disabledReason: null } as const]
          : []),
        ...(!drifted && readiness === 'ready' && plan.edit.editable
          ? [{ name: 'update-and-start', label: TASK_BAR_UPDATE_AND_START, tone: 'primary', disabledReason: null } as const]
          : []),
        {
          name: 'update-plan',
          label: !drifted && readiness === 'ready' && plan.edit.editable ? TASK_BAR_UPDATE_ONLY : TASK_BAR_UPDATE_PLAN,
          tone: drifted || (readiness === 'ready' && plan.edit.editable) ? 'secondary' : 'primary',
          disabledReason: plan.edit.editable ? null : plan.edit.reason ?? TASK_BAR_REVISE_REASON,
        },
        { name: 'discard-edits', label: TASK_BAR_DISCARD_EDITS, tone: 'secondary', disabledReason: null },
        { name: 'save-draft', label: TASK_BAR_SAVE_DRAFT, tone: 'secondary', disabledReason: TASK_BAR_SAVE_DRAFT_EDITING_REASON },
      ],
    };
  }
  if (readiness === 'started') {
    // A Run in Connectivity Wait (Issue #502; AUTH-007, OFF-006): what it waits for, cancelled directly, and the
    // connection setting beside it when the connection is what it waits for (OFF-009).
    // 等待运行名额 (Issue #49, S14; CONC-007): what it waits for in plain words, and 取消 before it begins.
    if (plan.state.key === 'queued') {
      return {
        readiness,
        summary,
        statement: null,
        note: plan.state.label === TASK_BAR_WAITING_FOR_IDLE ? TASK_BAR_WAITING_IDLE_NOTE : TASK_BAR_QUEUED_NOTE,
        status: stateWords(plan.state),
        actions: [{ name: 'cancel-wait', label: TASK_BAR_CANCEL_WAIT, tone: 'secondary', disabledReason: null }, runLink],
      };
    }
    if (plan.state.key === 'waiting') {
      return {
        readiness,
        summary,
        statement: null,
        note: plan.state.label === TASK_BAR_WAITING_FOR_IDLE ? TASK_BAR_WAITING_IDLE_NOTE : plan.state.label === TASK_BAR_WAITING_FOR_SLOT ? TASK_BAR_WAITING_SLOT_NOTE : TASK_BAR_WAITING_NOTE,
        status: stateWords(plan.state),
        actions: [
          ...(plan.state.label === TASK_BAR_WAITING_FOR_CONNECTION
            ? [{ name: 'connect', label: TASK_BAR_CONNECT, tone: 'secondary', disabledReason: null } as const]
            : []),
          { name: 'cancel-wait', label: TASK_BAR_CANCEL_WAIT, tone: 'secondary', disabledReason: null },
          runLink,
        ],
      };
    }
    // A Run under way (Issue #422; AUTH-010, CTRL-004, CTRL-005): 暂停 and 改计划重做 with why they wait, 取消任务 — which
    // opens the Cancellation Impact Summary and records nothing — and, once confirmed, 正在取消 and nothing else.
    const control = plan.runControl;
    if (control !== null) {
      if (control.cancelling) {
        return { readiness, summary, statement: null, note: TASK_BAR_CANCELLING_NOTE, status: stateWords(plan.state), actions: [runLink] };
      }
      if (control.pausing) {
        return { readiness, summary, statement: null, note: TASK_BAR_PAUSING_NOTE, status: stateWords(plan.state), actions: [runLink] };
      }
      // 任务等待你的说明 (Issue #422, S76d; CLAR-004): 等你回答 — the card above the plan says what to decide — with
      // 取消任务 and 改计划重做 beside it; nothing goes on until the editor answers.
      if (plan.state.key === 'awaiting-clarification') {
        const continuation = control.continuation;
        const asked = openQuestions(plan);
        return {
          readiness,
          summary,
          statement: null,
          // A kept progress that no longer reads back is never stated as a count: the questions are.
          note: continuation === null || continuation.unitsSettled === null
            ? (asked.count === 0 ? null : taskBarQuestionsNote(asked.count, asked.more))
            : taskBarAwaitingAnswerNote(continuation.unitsSettled, continuation.unitsTotal, asked.count, asked.more),
          status: asked.count === 0 ? stateWords(plan.state) : TASK_BAR_AWAITING_ANSWER,
          actions: [
            { name: 'cancel-run', label: TASK_BAR_CANCEL_RUN, tone: 'secondary', disabledReason: control.cancel.reason },
            ...relaunchActions(plan),
            runLink,
          ],
        };
      }
      // 结果待确认 (Issue #51, S16c; CTRL-007, CONT-011, CONT-016; ADR 0034): 查看未确认的部分 first, then 取消任务, which keeps
      // what was read and settles the uncertainty, and the way to the Run — never 续行 nor 改计划重做: nothing repeats those
      // ranges' requests until the editor has ended this Run.
      if (control.outcomeUnknown?.stopped === true) {
        const continuation = control.continuation;
        const count = plan.listPages?.['runControl.outcomeUnknown.units']?.total ?? control.outcomeUnknown.units.length;
        return {
          readiness,
          summary,
          statement: null,
          // A kept progress that no longer reads back is never stated as a count.
          note: count === 0 ? '上次发送的结果待核实，缺少分段记录。请先查看运行记录，这项任务不会重发。'
            : continuation === null || continuation.unitsSettled === null
            ? null
            : taskBarOutcomeUnknownNote(count, continuation.unitsSettled, continuation.unitsTotal),
          status: stateWords(plan.state),
          actions: [
            ...(count ? [{ name: 'view-unconfirmed', label: TASK_BAR_VIEW_UNCONFIRMED, tone: 'primary', disabledReason: null } as const] : []),
            { name: 'cancel-run', label: TASK_BAR_CANCEL_RUN, tone: 'secondary', disabledReason: control.cancel.reason },
            runLink,
          ],
        };
      }
      // A stopped Run that holds ranges whose results cannot be known says which, beside its own actions (Issue #51, S16c).
      const unconfirmedLink: TaskBarAction[] = control.outcomeUnknown === null ? []
        : [{ name: 'view-unconfirmed', label: TASK_BAR_VIEW_UNCONFIRMED, tone: 'secondary', disabledReason: null }];
      // 模型服务账户限额 (Issue #51, S16b; MODEL-018): 处理模型服务 and 续行 once the condition clears, 取消任务, 改计划重做.
      if (control.resume !== null && control.accountLimit !== null) {
        const continuation = control.continuation;
        return {
          readiness,
          summary,
          statement: null,
          // A kept progress that no longer reads back is never stated as a count.
          note: continuation === null || continuation.unitsSettled === null
            ? null
            : taskBarAccountLimitNote(control.accountLimit.unitOrdinal, continuation.unitsSettled, continuation.unitsTotal),
          status: stateWords(plan.state),
          actions: [
            { name: 'connect', label: TASK_BAR_RESOLVE_MODEL_SERVICE, tone: 'secondary', disabledReason: null },
            { name: 'resume', label: TASK_BAR_RESUME, tone: 'primary', disabledReason: control.resume.reason },
            { name: 'cancel-run', label: TASK_BAR_CANCEL_RUN, tone: 'secondary', disabledReason: control.cancel.reason },
            ...relaunchActions(plan),
            ...unconfirmedLink,
            runLink,
          ],
        };
      }
      // A stopped Run — 已暂停, or 任务已中断 · 可续行 (CONT-014, CONT-015): 续行 when its revalidation holds, else why not;
      // 取消任务, whose summary says what it kept; and the way to the Run.
      if (control.resume !== null) {
        const continuation = control.continuation;
        const continuationNote = plan.state.label === TASK_BAR_YIELDED ? TASK_BAR_YIELDED_NOTE
          : continuation === null ? null : taskBarContinuationNote(continuation.unitsSettled, continuation.unitsTotal, continuation.pendingAnswerUnits,
            plan.listPages?.['runControl.continuation.pendingAnswerUnits']?.total);
        const stopNote = control.stopReason === undefined || control.stopAt === undefined ? null : taskBarStopReasonNote(control.stopReason, control.stopAt);
        return {
          readiness,
          summary,
          statement: taskBarRestartStatement(plan.state) ?? (control.stopReason === undefined ? null : taskBarResumableStatement(control.stopReason)),
          note: [continuationNote, stopNote].filter((entry): entry is string => entry !== null).join('；') || null,
          status: plan.state.key === 'paused' || control.stopReason === undefined ? stateWords(plan.state) : taskBarResumableStatus(control.stopReason),
          actions: [
            ...(control.stopReason === 'proxy-unreachable' || control.stopReason === 'model-service-unreachable'
              ? [{ name: 'connect', label: TASK_BAR_PROXY_SETTINGS, tone: 'secondary', disabledReason: null } as const] : []),
            { name: 'resume', label: TASK_BAR_RESUME, tone: 'primary', disabledReason: control.resume.reason },
            { name: 'cancel-run', label: TASK_BAR_CANCEL_RUN, tone: 'secondary', disabledReason: control.cancel.reason },
            ...relaunchActions(plan),
            ...unconfirmedLink,
            runLink,
          ],
        };
      }
      // A Run that asked while it reads on says so (Issue #422, S76d): the question waits above the plan.
      const asked = openQuestions(plan);
      return {
        readiness,
        summary,
        statement: null,
        note: asked.count === 0 ? null : taskBarQuestionsNote(asked.count, asked.more),
        status: stateWords(plan.state),
        actions: [
          { name: 'pause', label: TASK_BAR_PAUSE, tone: 'secondary', disabledReason: control.pause.reason },
          { name: 'cancel-run', label: TASK_BAR_CANCEL_RUN, tone: 'secondary', disabledReason: control.cancel.reason },
          runLink,
        ],
      };
    }
    // 需要重新确认计划 (Issue #536; OFF-008): the Run waited for the network and its plan moved meanwhile, so it never ran.
    // 重新准备 makes the new plan and opens it; nothing starts until the editor starts it there.
    if (plan.state.key === 'plan-moved' && plan.reprepare !== null) {
      return {
        readiness,
        summary,
        statement: null,
        note: taskBarReprepareNote(plan.reprepare.reason, plan.relaunch != null),
        status: stateWords(plan.state),
        actions: [plan.relaunch != null ? { name: 'redo', label: TASK_BAR_REDO, tone: 'primary', disabledReason: null } : { name: 'reprepare', label: TASK_BAR_REPREPARE, tone: 'primary', disabledReason: null }, { name: 'cancel-wait', label: TASK_BAR_CANCEL_WAIT, tone: 'secondary', disabledReason: null }, runLink],
      };
    }
    // The same for a kind whose drawer prepares nothing (Issue #760, S74c): what moved, and where its own surface prepares it
    // again; 查看… opens that surface.
    if (plan.state.key === 'plan-moved') {
      return {
        readiness,
        summary,
        statement: null,
        note: `${plan.planMovedReason ?? `${stateWords(plan.state)}。`}${TASK_BAR_PLAN_MOVED_ELSEWHERE[plan.kind]}${blockedRunCancellable(plan) ? TASK_BAR_BLOCKED_CANCEL_NOTE : ''}`,
        status: stateWords(plan.state),
        actions: [...(blockedRunCancellable(plan) ? [{ name: 'cancel-wait', label: TASK_BAR_CANCEL_WAIT, tone: 'secondary', disabledReason: null } as const] : []), ...relaunchActions(plan), runLink],
      };
    }
    // 派发前已阻止 of a ledger kind (Issue #764): it never started; 取消 ends it and takes its item out of 待我处理.
    if (plan.state.key === 'blocked' && (blockedRunCancellable(plan) || plan.kind === 'baseline-analysis')) {
      return {
        readiness,
        summary,
        statement: taskBarRestartStatement(plan.state),
        note: TASK_BAR_BLOCKED_CANCEL_NOTE,
        status: stateWords(plan.state),
        actions: [{ name: 'cancel-wait', label: TASK_BAR_CANCEL_WAIT, tone: 'secondary', disabledReason: null }, ...relaunchActions(plan), runLink],
      };
    }
    // Run Budget Ceiling Reached (Issue #51, S16a): what the Run read and used, 调整预算并重做, and the partial results.
    if (plan.state.key === 'budget-reached' && plan.budgetStop !== null) {
      return {
        readiness,
        summary,
        statement: null,
        note: plan.budgetStop.launchSetsCeiling ? `${taskBarBudgetStopNote(plan.budgetStop)}。${TASK_BAR_BUDGET_LAUNCH_NOTE}` : taskBarBudgetStopNote(plan.budgetStop),
        status: stateWords(plan.state),
        actions: [
          ...relaunchActions(plan, 'primary'),
          { name: 'run-link', label: TASK_BAR_VIEW_PARTIAL, tone: 'secondary', disabledReason: null },
        ],
      };
    }
    return {
      readiness,
      summary,
      statement: taskBarRestartStatement(plan.state),
      note: null,
      status: plan.state.key === 'recorded' ? TASK_BAR_RECORDED : plan.state.key === 'cancelled' ? TASK_BAR_CANCELLED : stateWords(plan.state),
      // 改计划重做 (Issue #422, S76c): a Run the editor cancelled after it began can be redone as a new Task.
      actions: [...relaunchActions(plan), ...(betweenReviewCategories(plan) ? [{ name: 'cancel-run', label: TASK_BAR_CANCEL_RUN, tone: 'secondary', disabledReason: null } as const] : []), runLink],
    };
  }
  if (readiness === 'offline') {
    // 离线 (§6; AUTH-002, OFF-004): the one start this state offers records the Run and it waits; the draft
    // action sits beside it in OFF-004's words, and neither is preselected. A kind without a Connectivity Wait
    // (Issue #706) shows 开始任务 disabled with why instead.
    if (!TASK_BAR_WAITS_FOR_CONNECTIVITY[plan.kind]) {
      const reason = TASK_BAR_OFFLINE_LATER;
      return {
        readiness,
        summary,
        statement: TASK_BAR_STATEMENT,
        note: reason,
        status: null,
        actions: [{ name: 'start', label: TASK_BAR_START, tone: 'primary', disabledReason: reason }, revise, SAVE_DRAFT],
      };
    }
    return {
      readiness,
      summary,
      statement: TASK_BAR_STATEMENT,
      note: TASK_BAR_NOTES.offline,
      status: null,
      actions: [
        { name: 'start-when-online', label: TASK_BAR_START_WHEN_ONLINE, tone: 'primary', disabledReason: null },
        { name: 'save-draft', label: TASK_BAR_SAVE_DRAFT_ONLY, tone: 'secondary', disabledReason: null },
        revise,
      ],
    };
  }
  if (readiness === 'changed') {
    return {
      readiness,
      summary,
      statement: TASK_BAR_STATEMENT,
      note: plan.drift?.resolution ?? TASK_PLAN_DRIFT_HEADING,
      status: null,
      actions: [
        // 按新计划开始 (Issue #1431 item 41): the changed plan is reconfirmed and started in one click once its change is shown;
        // 重新确认计划 alone stays a choice.
        ...(plan.start.reconfirm === null ? [] : [
          { name: 'reconfirm-and-start', label: TASK_BAR_RECONFIRM_AND_START, tone: 'primary', disabledReason: null } as const,
          { name: 'reconfirm-plan', label: TASK_BAR_RECONFIRM, tone: 'secondary', disabledReason: null } as const,
        ]),
        ...(plan.drift === null || plan.drift.entries.length === 0 ? [] : [{ name: 'view-plan-revision', label: TASK_PLAN_DRIFT_VIEW, tone: 'secondary', disabledReason: null } as const]),
        revise,
        SAVE_DRAFT,
      ],
    };
  }
  // A plan that can never be started (Issue #432 re-review): why, beside a 开始任务 that says it, and nothing that starts it.
  if (readiness === 'unavailable') {
    const reason = plan.start.unavailableReason ?? TASK_BAR_UNAVAILABLE;
    return {
      readiness,
      summary,
      statement: null,
      note: reason,
      status: null,
      actions: [{ name: 'start', label: TASK_BAR_START, tone: 'primary', disabledReason: reason }],
    };
  }
  if (readiness === 'needs-connection') {
    const note = TASK_BAR_NOTES['needs-connection'];
    return {
      readiness,
      summary,
      statement: TASK_BAR_STATEMENT,
      note,
      status: null,
      actions: [
        { name: 'start', label: TASK_BAR_START, tone: 'primary', disabledReason: note },
        { name: 'connect', label: TASK_BAR_CONNECT, tone: 'secondary', disabledReason: null },
        revise,
        SAVE_DRAFT,
      ],
    };
  }
  return {
    readiness,
    summary,
    statement: TASK_BAR_STATEMENT,
    note: readiness === 'ready' ? null : readiness === 'no-route'
      ? technicalWords(TASK_BAR_NOTES[readiness], '当前设置只能记录任务，暂时无法执行。') : TASK_BAR_NOTES[readiness],
    status: null,
    actions: [{ name: 'start', label: TASK_BAR_START, tone: 'primary', disabledReason: null }, revise, SAVE_DRAFT],
  };
}

// ---- the activity card (Issue #422, AUTH-011) -----------------------------------------------------------------

type Activity = NonNullable<TaskPlanRunControlProjection['activity']>;

function activityTimes(activity: Activity, since: string | null, now: number) {
  const step = activity.currentUnitStartedAt;
  return [step && `本步 ${elapsedLabel(now - Date.parse(step))}`, since && `总经过 ${elapsedLabel(now - Date.parse(since))}`].filter(Boolean);
}

export const TASK_PLAN_ACTIVITY_TITLE = '运行动态';
/** A Run no execution of this service holds: AI7 closed while it ran, so nothing reports where it is. */
export const TASK_PLAN_ACTIVITY_UNREPORTED = '任务在上次关闭时未结束，目前没有运行；可以取消后另做一份计划。';
/** LIVE-003's words, kept as they are (ADR 0077): over this Run's own bar, the step says so and claims nothing more. */
export const TASK_PLAN_ACTIVITY_STALE = '本步骤用时已超过通常水平';

/**
 * AUTH-011's rows, from the Run Liveness Signal the execution owner reports: the editorial phase, the current object,
 * the time on this step and since the Run began, the attempt's state, the last update, and the milestones reached.
 * Elapsed time is computed from the shown instants at `nowMs`, never estimated; nothing here is a percentage.
 */
export function taskPlanActivityRows(
  activity: NonNullable<TaskPlanRunControlProjection['activity']>,
  executingSince: string | null,
  nowMs: number,
  update: TaskPlanRunControlProjection['update'] = null,
): ReadonlyArray<readonly [string, string]> {
  const stepMs = activity.currentUnitStartedAt === null ? null : nowMs - Date.parse(activity.currentUnitStartedAt);
  const elapsed = [
    ...(stepMs === null ? [] : [`本步 ${elapsedLabel(stepMs)}`]),
    ...(executingSince === null ? [] : [`运行 ${elapsedLabel(nowMs - Date.parse(executingSince))}`]),
  ].join(' · ') || '—';
  if (!technicalLayerVisible) {
    return [
      ['阶段', RUN_LIVENESS_STAGE_LABELS[activity.stage]],
      ['进度', `${runningWork(activity).text} · 追加调用次数随结果变化`],
      ...(executingSince === null ? [] : [['总经过', elapsedLabel(nowMs - Date.parse(executingSince))] as const]),
      ...(activity.inFlightUnits ?? []).map((unit): readonly [string, string] => [`第 ${unit.unitOrdinal} 部分`,
        unit.requestState === 'waiting-for-capacity' ? '等待空位' : unit.requestState === 'admitted' ? attemptStateLabel(unit.attemptState) : '本机处理中']),
      ...(stepMs === null ? [] : [['本步用时', elapsedLabel(stepMs)] as const]),
      ['上次更新', localInstantLabel(activity.lastTransitionAt)],
    ];
  }
  // An update Run names its range among the whole manuscript, and counts only the ranges it reads again, as ②A does.
  const current = activity.stage !== 'units'
    ? RUN_LIVENESS_STAGE_LABELS[activity.stage]
    : activity.currentUnitOrdinal === null
      ? technicalWords('两个阅读范围之间')
      : update === null
        ? technicalWords(`第 ${activity.currentUnitOrdinal} 个阅读范围（共 ${activity.unitsTotal} 个）`)
        : technicalWords(`第 ${activity.currentUnitOrdinal} 个阅读范围（全书共 ${update.manuscriptUnits} 个，这次重新分析 ${activity.unitsTotal} 个）`);
  return [
    ['阶段', RUN_LIVENESS_STAGE_LABELS[activity.stage]],
    ['当前', current],
    ['用时', elapsed],
    ['尝试', activity.attemptState === null ? '—' : attemptStateLabel(activity.attemptState)],
    ['上次更新', localInstantLabel(activity.lastTransitionAt)],
    ['进展', technicalWords(`已读完 ${activity.unitsSettled} / ${activity.unitsTotal} 个阅读范围${update === null ? '' : '（只算要重新分析的）'} · 已完成模型回合 ${activity.completedAttempts} 次`)],
    ...(activity.inFlightUnits ?? []).map((unit): readonly [string, string] => [technicalWords(`阅读范围 ${unit.unitOrdinal}`),
      [unit.requestState === 'waiting-for-capacity' ? '等待模型请求名额' : unit.requestState === 'admitted' ? attemptStateLabel(unit.attemptState) : '正在处理工具或本地步骤',
        ...(unit.admittedRequestStartedAt === null ? [] : [`本次请求 ${elapsedLabel(nowMs - Date.parse(unit.admittedRequestStartedAt))}`])].join(' · ')]),
  ];
}

/** Whether the step in flight has run longer than this Run can account for (LIVE-003), as ②A judges it. */
export function taskPlanActivityIsStale(activity: NonNullable<TaskPlanRunControlProjection['activity']>, nowMs: number): boolean {
  if (activity.stage === 'units' && activity.inFlightUnits !== undefined) return activity.inFlightUnits.some((unit) => unit.requestState === 'admitted' &&
    unit.admittedRequestStartedAt !== null && runStepIsStale(nowMs - Date.parse(unit.admittedRequestStartedAt), activity.longestSettledUnitMs));
  return activity.currentUnitStartedAt !== null && runStepIsStale(nowMs - Date.parse(activity.currentUnitStartedAt), activity.longestSettledUnitMs);
}

// ---- the status card of ordinary mode (Issue #1527; plan #1516 review item 5.3) -------------------------------

/**
 * Ordinary mode names the switch one way, whichever way the drawer was opened: 运行 is the Task's state, 计划 is what it was set up
 * to do. Developer mode keeps 精简 · 完整 ({@link TASK_DRAWER_MODES}).
 */
export const TASK_DRAWER_VIEW_NAMES: Readonly<Record<TaskDrawerMode, string>> = { compact: '运行', full: '计划' };
export const TASK_STATUS_VIEW_RESULT = '查看结果';

/** The title of ordinary mode names the Task, in the procedure's own name; the drawer's own title until the plan is read. */
export function taskStatusName(plan: TaskPlanProjection): string {
  return plan.goal.chips.procedure.length === 0 ? TASK_DRAWER_TITLE : plan.goal.chips.procedure;
}

/** How long a Run has taken, in the largest two units: `45 秒`, `3 分 12 秒`, `1 小时 5 分`. */
export function taskStatusDuration(elapsedMs: number): string {
  const seconds = Math.max(0, Math.round(elapsedMs / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** The same working stretches and completion count in the drawer, Book panel and overview (I-12). */
export function taskWorkLine(work: TaskWorkProjection | null | undefined, nowMs: number): string | null {
  if (work == null) return null;
  const elapsed = work.workedMs + (work.workingSince === null ? 0 : Math.max(0, nowMs - Date.parse(work.workingSince)));
  const requests = technicalLayerVisible ? work.finished?.requests : null;
  return `用时 ${taskStatusDuration(elapsed)}${requests == null ? '' : ` · ${groupedCount(requests)} 次模型调用`}`;
}

/**
 * What the card reads beside the plan, from the Task's row in the 任务总览: the Task's frozen model and what it formed.
 * Working time and completion counts come directly from the plan. `outcome` is `null` until the row was read.
 */
export interface TaskStatusFacts {
  readonly modelLabel: string | null;
  readonly outcome: null | { readonly kind: 'result'; readonly what: string } | { readonly kind: 'none'; readonly reason: string | null };
}

/** The Task's row as the drawer is handed it, or reads it: the overview's own row, or what the Book's 任务 panel holds of it. */
export interface TaskStatusRow {
  readonly state: 'running' | 'queued' | 'waiting' | 'paused' | 'completed' | 'cancelled' | 'stopped';
  readonly result: BookTaskItemProjection['result'];
  readonly usage: { readonly calls: number; readonly elapsed: number } | null;
  readonly attention: GlobalAttentionItemProjection;
}

const RESULT_WORDS: Readonly<Record<NonNullable<BookTaskItemProjection['result']>['kind'], string>> = {
  'analysis-revision': '一份基线分析', 'review-run': '审阅发现与审阅报告', dialogue: '对话的回答',
};

/** Whether the plan says the Run is over: it settled, was cancelled or stopped, or never began. */
export function taskStatusEnded(plan: TaskPlanProjection): boolean {
  return ['settled', 'recorded', 'cancelled', 'cancelled-after-start', 'stopped', 'blocked'].includes(plan.state.key);
}

/** Whether the row says the Task ended. */
export function taskStatusRowEnded(row: Pick<TaskStatusRow, 'state'>): boolean {
  return row.state === 'completed' || row.state === 'cancelled' || row.state === 'stopped';
}

/** What a Task that ended formed, as its row says it: a result 查看结果 opens — named by what it is — or nothing, with the reason the record gives. */
export function taskStatusOutcome(row: TaskStatusRow, kind: TaskPlanKind): TaskStatusFacts['outcome'] {
  if (row.result !== null) return { kind: 'result', what: RESULT_WORDS[row.result.kind] };
  if (row.attention.object.kind === 'task') return { kind: 'result', what: TASK_BAR_OUTCOMES[kind] };
  return { kind: 'none', reason: row.attention.facts.completion?.reason ?? null };
}

export interface TaskStatusLines {
  /** The Run's measured progress, `null` when nothing measures it (waiting, queued, finished). */
  readonly progress: { readonly settled: number; readonly total: number; readonly text: string } | null;
  /** The one sentence of a Task that ended, or that nothing is running. */
  readonly sentence: string | null;
  /** LIVE-003's warning, present only while the step in flight has run longer than this Run's own steps did. */
  readonly stale: string | null;
  /** The working time and completion count, alongside the stage while running. */
  readonly line: string | null;
  /** What the Run Budget Ceiling does, when the plan froze one and the Run is not over. */
  readonly ceiling: string | null;
  /** `模型 名称@思考强度`, the level in the editor's word (developer mode: the record's own level name). */
  readonly model: string | null;
  /** Whether 查看结果 has a result to open: the Task ended and formed one. `sent`: the Skills an ended Task's records say were sent (#1772). */
  readonly resultReady: boolean; readonly sent?: readonly string[] | null;
}

/** The one sentence of a Task that ended: what it formed when its row says, otherwise only that it ended. */
function taskStatusSentence(plan: TaskPlanProjection, facts: TaskStatusFacts): string | null {
  if (plan.runOutcome?.reason) return null;
  switch (plan.state.key) {
    case 'settled':
      if (facts.outcome === null) return '已完成。';
      return facts.outcome.kind === 'result' ? `已完成，得到${facts.outcome.what}。`
        : `已完成，没有可以查看的结果${facts.outcome.reason === null ? '。' : `：${serviceWords(facts.outcome.reason)}`}`;
    case 'recorded': return `${TASK_BAR_RECORDED}。`;
    case 'cancelled': return `${TASK_BAR_CANCELLED}。`;
    case 'cancelled-after-start': return `${TASK_BAR_CANCELLED_NOTE}。`;
    case 'stopped': case 'blocked': return `${stateWords(plan.state)}。`;
    default: return null;
  }
}

/**
 * The status card of a started Task in ordinary mode (Issue #1527): the Run's progress, its stage and, while a step runs longer than
 * this Run's steps did, that warning, the budget ceiling and the model it runs on; once it ended, one sentence of what it came to,
 * how long it worked and the model. A state that says more in the bar — a wait, a pause, a question — leaves its one sentence to the bar.
 */
export function taskStatusLines(plan: TaskPlanProjection, facts: TaskStatusFacts, nowMs: number): TaskStatusLines {
  const control = plan.runControl;
  const activity = control?.activity ?? null;
  const modelLabel = plan.work?.finished ? plan.work.finished.modelLabel : facts.modelLabel;
  const model = modelLabel === null ? null : `模型 ${modelEffortWords(modelLabel)}`;
  const work = taskWorkLine(plan.work, nowMs);
  const ceiling = taskPlanCeilingLine(plan);
  const share = (settled: number, total: number): string => `已完成约 ${total === 0 ? 0 : Math.floor((settled / total) * 100)}%`;
  if (activity !== null) {
    return {
      progress: runningWork(activity),
      sentence: null, stale: taskPlanActivityIsStale(activity, nowMs) ? TASK_PLAN_ACTIVITY_STALE : null,
      line: [RUN_LIVENESS_STAGE_LABELS[activity.stage], ...activityTimes(activity, control?.executingSince ?? null, nowMs), runningWork(activity).text, work].filter(Boolean).join(' · '), ceiling, model, resultReady: false,
    };
  }
  const kept = control?.continuation ?? plan.budgetStop;
  const settled = kept?.unitsSettled ?? null;
  const progress = settled === null || kept === null ? null : { settled, total: kept.unitsTotal, text: share(settled, kept.unitsTotal) };
  if (control !== null) {
    // A Run no execution holds says so; every other stopped Run leaves its sentence to the bar's note.
    return { progress, sentence: control.continuation === null && taskBarView(plan).note === null ? TASK_PLAN_ACTIVITY_UNREPORTED : null, stale: null, line: work, ceiling, model, resultReady: false };
  }
  const ended = taskStatusEnded(plan);
  return {
    progress, sentence: taskStatusSentence(plan, facts), stale: null, line: work, ceiling: ended ? null : ceiling, model,
    resultReady: ended && facts.outcome?.kind === 'result', sent: taskSkillUsageLines(plan.work?.finished?.skillUsage),
  };
}

// ---- the surfaces that raise a Task (S72 D4) ---------------------------------------------------------------

/** The one line a surface keeps where its inline plan used to be; the plan itself opens in the drawer. */
export function taskPlanSummaryLine(parts: ReadonlyArray<string>): string {
  return `计划：${parts.filter((part) => part.length > 0).join(' · ')}`;
}

/** A Task prepared from a Task Intent Draft (Issue #423, slice 7a): the 目标块 leads with the editor's own sentence. */
export function taskPlanDraftSentence(sentence: string): string {
  return `你的要求：「${sentence}」`;
}
