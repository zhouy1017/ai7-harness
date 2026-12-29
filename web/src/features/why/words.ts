import type { CoverageState } from "../../generated/CoverageState";
import type { GapNext } from "../../generated/GapNext";
import type { GapWhy } from "../../generated/GapWhy";
import type { Need } from "../../generated/Need";
import type { PlanStopped } from "../../generated/PlanStopped";
import type { Refusal } from "../../generated/Refusal";
import type { TaskAction } from "../../generated/TaskAction";
import type { TaskState } from "../../generated/TaskState";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { UnknownWhy } from "../../generated/UnknownWhy";
import type { WorkKind } from "../../generated/WorkKind";

/** 为什么没做到，和编辑现在可以做什么。任务、审阅、文档几页说的都是这一份，不各写一套。 */
export type Words = { what: string; action: string };

const REFUSALS: Record<Refusal, Words> = {
  rate_limited: {
    what: "服务商说请求太多，让等一会儿。",
    action: "过一会儿再继续。",
  },
  balance_exhausted: {
    what: "这个账号的余额用完了。",
    action: "去服务商那边充值，再回来继续；也可以改用别的模型。",
  },
  window_exhausted: {
    what: "这个账号这一段时间的额度用完了。",
    action: "等额度恢复再继续，或者改用别的模型。",
  },
  context_too_long: {
    what: "这部分内容太长，模型一次装不下。",
    action: "改用能装更长内容的模型，再补查这一部分。",
  },
  truncated: {
    what: "模型写到一半，到了一次能写的上限。",
    action: "写好的已经留下，接着做会补上缺的。",
  },
};

const NEEDS: Record<Need, string> = {
  tool_loop: "这个模型的接入方式不能边查原文边回答。",
  web_search: "这个模型的接入方式不能联网查资料。",
};

const GAPS: Record<
  Exclude<GapWhy["kind"], "refused" | "tool_missing">,
  Words
> = {
  op_not_allowed: {
    what: "这类任务不能做这一步。",
    action: "换一种任务来做。",
  },
  outside_grant: {
    what: "这一步要用的内容不在你同意的范围里，所以没有做。",
    action: "要做的话，重新开始一次，把范围选进去。",
  },
  no_model: {
    what: "这一步要用的模型还没有配。",
    action: "去设置里配好模型，再接着做。",
  },
  same_error: {
    what: "同样的错连着出了几次，先停下了。",
    action: "看看发送记录里是什么错，处理好再继续。",
  },
  no_progress: {
    what: "试了几次都没有进展，先停下了。",
    action: "换个模型，或者把范围改小一些再试。",
  },
  service_down: {
    what: "一直连不上模型服务。",
    action: "看看网络，或者过一会儿再继续。",
  },
  bad_answer: {
    what: "模型答得不合要求，重问过一次还是不行。",
    action: "补查这一部分，或者换个模型。",
  },
  result_unknown: {
    what: "请求发出去了，不知道服务商收到没有。",
    action: "看过说明再决定要不要重发。重发可能会多算一次钱。",
  },
  key_rejected: {
    what: "密钥没有通过，或者登录过期了。",
    action: "去设置里换密钥或重新登录，再接着做。",
  },
  model_missing: {
    what: "服务商没有这个模型，或者这个账号不能用它。",
    action: "去设置里换一个模型，再接着做。",
  },
  would_not_answer: {
    what: "模型不肯回答这一部分。",
    action: "这一部分换个模型补查，或者自己看一遍。",
  },
  provider_error: {
    what: "模型服务那边出了错。",
    action: "过一会儿再补查；一直这样，换个模型。",
  },
  not_read_whole: {
    what: "这一部分没有读全，结果不算数。",
    action: "补查这一部分，最好换用密钥接入的模型。",
  },
  storage_failed: {
    what: "这台电脑上记不下发送记录，所以停住没有发。",
    action: "看看磁盘还有没有空间，再接着做。",
  },
  skipped: { what: "这一步不需要做，跳过了。", action: "不用处理。" },
  unplaced: {
    what: "说的那一处，在现在的稿件里认不准是哪里。",
    action: "看看这一条，在稿件里指给它。",
  },
  quote_not_found: {
    what: "引的原文在稿件里找不到，所以没有采用。",
    action: "补查这一部分。",
  },
  spoiler: {
    what: "写出来的内容会泄露结局，没有交出来。",
    action: "重新写一次，或者换个说法来要求。",
  },
  blocked: {
    what: "前面一步没有做成，这一步还没有开始。",
    action: "先处理前面那一步，再接着做。",
  },
  withdrawn: {
    what: "做到一半，你改了范围或者取消了这一部分。",
    action: "还想做的话，补查这一部分。",
  },
  rolled_back: {
    what: "用的审稿方法退回了旧的一版，这一部分要重查。",
    action: "补查这一部分。",
  },
  draft_replaced: {
    what: "稿件已经换了一稿。",
    action: "在新的一稿上重新开始。",
  },
  restored: {
    what: "这份是从备份恢复的，备份以后又做过什么，看不出来。",
    action: "接着做，备份以后做过的可能会重新发送，再算一次钱。",
  },
  foreign_text: {
    what: "这一步读过从外面来的文字，不让它接着发送或者改动稿件。",
    action: "看看它要做什么，要做的话由你来点。",
  },
  personal_taste: {
    what: "这一条看着是个人口味，不是错误，所以没有写进结论。",
    action: "觉得有道理，可以自己写成批注。",
  },
  old_not_updated: {
    what: "这里还是上一稿的结论，没有照新的一稿更新。",
    action: "要新的结论，就重新审这一部分。",
  },
  source_stale: {
    what: "查到的来源过了有效期，不能再算数。",
    action: "重新核实这一条。",
  },
  must_redo: {
    what: "改动太大，以前的结论不能接着用。",
    action: "重新审这一部分。",
  },
  not_compared: {
    what: "这一处还没有和别的地方比过。",
    action: "补查这一部分。",
  },
  tools_not_proven_off: {
    what: "这家官方客户端没有证明自带的工具全关掉了，所以没有把稿件发给它。",
    action: "去设置里换用密钥接入的模型，或者换一家客户端。",
  },
};

export function gapWords(why: GapWhy): Words {
  switch (why.kind) {
    case "refused":
      return REFUSALS[why.refusal];
    case "tool_missing":
      return {
        what: NEEDS[why.need],
        action: "在设置里换一个能做这件事的模型，再接着做。",
      };
    default:
      return GAPS[why.kind];
  }
}

const STOPPED: Record<PlanStopped, Words> = {
  too_late: {
    what: "到点的时候软件没有开着，已经过了一天多。",
    action: "看看还要不要做，要做就点继续。",
  },
  grant_changed: {
    what: "你改过这个任务的范围，或者取消了它。",
    action: "还要做的话，重新开始一次。",
  },
  round_changed: {
    what: "稿件已经换了一稿。",
    action: "在新的一稿上重新开始。",
  },
  account_changed: {
    what: "账号、登录或者用的模型换过了。",
    action: "看看换得对不对，再点继续。",
  },
  client_changed: {
    what: "官方客户端换了版本，检查没有通过。",
    action: "去设置里重新检查这个客户端，再点继续。",
  },
  rolled_back: {
    what: "用的审稿方法退回了旧的一版。",
    action: "看看要重查哪些，再点继续。",
  },
  no_progress: {
    what: "到点试了几次，都没有往下做成。",
    action: "换个模型，或者过一阵子再继续。",
  },
  still_busy: {
    what: "到点的时候，这个账号一直被别的任务占着。",
    action: "等别的任务做完，再点继续。",
  },
  no_reset_time: {
    what: "额度还没有恢复，服务商没有说什么时候恢复。",
    action: "过一阵子自己点继续，或者改用别的模型。",
  },
  probe_refused: {
    what: "到点试着继续，服务商没有接受。",
    action: "看看这个任务写的原因，处理好再继续。",
  },
  result_unknown: {
    what: "上一次发出去的，不知道服务商收到没有。",
    action: "看过说明再决定要不要重发。",
  },
  nothing_left: { what: "没有还要做的了。", action: "看结果就行。" },
  restored: {
    what: "这份是从备份恢复的，原来排好的继续停掉了。",
    action: "接着做，备份以后做过的可能会重新发送，再算一次钱。",
  },
};

export function stoppedWords(why: PlanStopped): Words {
  return STOPPED[why];
}

const RESEND = "看过说明再决定要不要重发。重发可能会多算一次钱。";

const UNKNOWN: Record<UnknownWhy, Words> = {
  not_connected: { what: "没有连上服务商。", action: "看看网络，再重发。" },
  no_ending: { what: "还没有答完，连接就断了。", action: RESEND },
  app_stopped: { what: "发出去以后，软件关掉了。", action: RESEND },
  key_rejected: {
    what: "密钥没有通过，或者登录过期了。",
    action: "去设置里换密钥或重新登录，再重发。",
  },
  model_missing: {
    what: "服务商没有这个模型，或者这个账号不能用它。",
    action: "去设置里换一个模型，再重发。",
  },
  would_not_answer: {
    what: "模型不肯回答。",
    action: "换个模型，或者自己看这一部分。",
  },
  provider_error: { what: "模型服务那边出了错。", action: RESEND },
  unreadable: { what: "答是答了，内容读不懂。", action: RESEND },
  wrong_model: {
    what: "回答的不是你选的那个模型。",
    action: "去设置里看看这个账号配得对不对，再重发。",
  },
  client_not_started: {
    what: "官方客户端没有打开成。",
    action: "去设置里检查这个客户端，再重发。",
  },
  client_retried: {
    what: "官方客户端自己又发了一次，前一次可能已经收到了。",
    action: RESEND,
  },
  tool_used: {
    what: "官方客户端用了不该用的工具，这次的回答不算数。",
    action: "换用密钥接入的模型来做。",
  },
  not_read_whole: {
    what: "官方客户端中途把前面的内容缩短了，这次的回答不算数。",
    action: "换用密钥接入的模型来做。",
  },
  client_out_of_quota: {
    what: "官方客户端说额度用完了，说不准前面收到没有。",
    action: "等额度恢复，看过说明再决定要不要重发。",
  },
  client_too_long: {
    what: "官方客户端说内容太长，说不准前面收到没有。",
    action: "换个能装更长内容的模型来做。",
  },
};

/** 发出去以后不知道结果的那一次，是怎么回事。没有说是怎么回事的，照“不知道收到没有”说。 */
export function unknownWords(why: UnknownWhy | null): Words {
  return why ? UNKNOWN[why] : GAPS.result_unknown;
}

/** 任务走到了哪里。 */
export const TASK_STATES: Record<TaskState, string> = {
  waiting: "等着开始",
  running: "正在做",
  done: "做完了",
  done_with_gaps: "做完了，有几处没查到",
  interrupted: "停下了",
  cancelled: "已取消",
  failed: "没有做成",
};

/** 停着等额度、到点会自己接着做的，和要编辑去管的停下分开说。 */
export const stateWords = ({ state, plan }: TaskSummary): string =>
  plan?.state === "scheduled" ? "在等额度重置" : TASK_STATES[state];

/** 任务做到哪一步、一次发送是为了什么：任务页、设置里的请求明细都用这一份。 */
export const WORKS: Record<WorkKind, string> = {
  local_check: "本地规则检查",
  recheck: "模型复审",
  close_check: "分段细查",
  scan: "专项查找",
  deep_read: "通读",
  reconcile: "汇总和回读核对",
  report: "写审稿报告",
  rewrite_selection: "改这段",
  ask: "回答提问",
  set_standard: "定审阅标准",
  build_archive: "整理全书资料",
  rewrite_comments: "改写批注",
  derived_document: "写文章",
  plan: "安排任务",
  fact_check: "联网核查",
  compare_document: "核对文档和稿件",
  compare_volumes: "各卷对照",
  sample_review: "抽样复核",
  series_archive: "整理书系资料",
  translate: "翻译资料",
  arrange_words: "整理字表",
  draft_skill: "拟技能草稿",
  learn: "归纳规则建议和习惯",
  converse: "工作区对话",
};

/** 任务上的按钮。服务给哪几样就放哪几个。 */
export const TASK_ACTIONS: Record<TaskAction, string> = {
  continue: "接着做",
  continue_now: "现在就继续",
  cancel_plan: "不自动继续",
  restore_plan: "恢复自动继续",
  switch_route: "改用别的模型",
  set_up_model: "去设置里配模型",
  resend: "看说明，再决定重发",
  fill_gaps: "补查没查到的",
  see_result: "看结果",
  cancel: "取消任务",
};

/** 缺口的下一步。 */
export const GAP_NEXT: Record<GapNext, string> = {
  continue: "接着做",
  fill: "补查这一部分",
  fill_low: "复核把握不大的",
  place: "在稿件里指给它",
  see_finding: "看这一条",
  see_sends: "看发送记录",
  set_up_model: "去设置里配模型",
};

/** 查到了没有。 */
export const COVERAGE: Record<CoverageState, string> = {
  checked: "已查",
  updated: "按改动查过",
  minor_kept: "只有小改，沿用以前的结果",
  kept_unchecked: "沿用旧稿的结论，没有复核",
  unchecked: "还没查",
  changed: "改动以后没查",
  skipped: "不用查",
  low: "把握不大，没有复核",
  refused: "服务商没有接受",
  unknown: "不知道结果",
  unplaced: "对不上稿件里的位置",
  not_read_whole: "没有读全",
  to_recheck: "要补查",
};
