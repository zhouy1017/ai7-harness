// 设置页上用的字。没做到的原因能对上的，用 features/why/words.ts 的那一句。

import type { Billing } from "../../generated/Billing";
import type { ConnectionItem } from "../../generated/ConnectionItem";
import type { ConnectionProblem } from "../../generated/ConnectionProblem";
import type { ContentKind } from "../../generated/ContentKind";
import type { ModelTier } from "../../generated/ModelTier";
import type { Provider } from "../../generated/Provider";
import type { SendRecord } from "../../generated/SendRecord";
import type { Usage } from "../../generated/Usage";
import type { UsageKind } from "../../generated/UsageKind";
import type { WorkKind } from "../../generated/WorkKind";
import { gapWords, unknownWords, type Words } from "../../features/why/words";

export const TIERS: Record<ModelTier, { name: string; use: string }> = {
  low: { name: "低档", use: "机械检查、整理" },
  medium: { name: "中档", use: "通读、联网核查" },
  high: { name: "高档", use: "汇总判断、审稿报告" },
};

export const BILLING: Record<Billing, string> = {
  metered: "按量付费",
  bundle: "套餐",
  subscription: "订阅",
  unknown: "计费方式不清楚",
};

export const providerName = ({ name, site }: Provider): string =>
  site ? `${name}（${site}）` : name;

export const CHECK_ITEMS: Record<ConnectionItem, string> = {
  account: "账号连通",
  model: "模型可见",
  generation: "生成",
};

export const PROBLEMS: Record<ConnectionProblem, Words> = {
  no_credential: {
    what: "还没有填密钥，或者还没有登录。",
    action: "填好密钥或登录以后再测。",
  },
  key_rejected: {
    what: gapWords({ kind: "key_rejected" }).what,
    action: "换一把密钥，或者重新登录，再测。",
  },
  no_quota: {
    what: gapWords({ kind: "refused", refusal: "balance_exhausted" }).what,
    action: "去服务商那边充值或看看额度，再测。",
  },
  network: {
    what: unknownWords("not_connected").what,
    action: "看看网络和下面的代理设置，再测。",
  },
  model_missing: {
    what: gapWords({ kind: "model_missing" }).what,
    action: "换一个模型，或者核对部署号，再测。",
  },
  provider_error: {
    what: gapWords({ kind: "provider_error", status: null }).what,
    action: "过一会儿再测。",
  },
  client_missing: {
    what: "官方客户端没有装，或者版本不能用。",
    action: "装好或升级这个客户端，再测。",
  },
};

export const WORKS: Record<WorkKind, string> = {
  local_check: "本地检查",
  recheck: "复核",
  close_check: "分段细查",
  scan: "通读前的扫读",
  deep_read: "通读",
  reconcile: "前后对账",
  report: "写报告",
  rewrite_selection: "改这段",
  ask: "提问",
  set_standard: "判断审阅标准",
  build_archive: "整理本书档案",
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

export const CONTENTS: Record<ContentKind, string> = {
  manuscript: "稿件",
  archive: "本书档案",
  rules: "规则",
  instructions: "做法说明",
  findings: "已找到的问题",
  document: "文档",
  reference: "参考资料",
  request: "你的要求",
  queries: "检索词",
  claims: "要核实的说法",
  excerpts: "网页摘录",
  whole_material: "整份资料",
  skill_source: "外来技能的文字",
  feedback: "你处置过的意见和理由",
  conversation: "对话",
};

export const USAGE: Record<UsageKind, string> = {
  sent_characters: "发出字数",
  received_characters: "收到字数",
  thinking_characters: "思考字数",
  fresh: "新读",
  cached: "缓存重读",
  output: "输出",
  searches: "搜索",
  elapsed_ms: "耗时",
};

export const USAGE_KINDS = Object.keys(USAGE) as (keyof Usage)[];

/** 没有报的写“未知”，不写 0。 */
export const amount = (kind: UsageKind, value: number | null): string =>
  value === null
    ? "未知"
    : kind === "elapsed_ms"
      ? `${(value / 1000).toFixed(1)} 秒`
      : String(value);

export function outcomeWords({ stage, outcome, why }: SendRecord): string {
  if (stage === "cancelled") return "登记以后取消了，没有发出去。";
  if (stage === "registered") return "登记了，还没有发出去。";
  if (outcome === null) return "发出去了，还没有结果。";
  if (outcome === "completed") return "做成了。";
  if (outcome === "unknown") return unknownWords(why).what;
  return gapWords({ kind: "refused", refusal: outcome }).what;
}

export const sendKind = ({ stage, replayed }: SendRecord): string =>
  replayed
    ? "回放，没有真的发送"
    : stage === "registered" || stage === "cancelled"
      ? "没有发出去"
      : "真实发送";
