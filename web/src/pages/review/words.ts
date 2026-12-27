// 审阅页自己的叫法。没做到的原因、任务和覆盖的状态名、按钮和下一步在 `features/why/words.ts`。

import type { CoverageStage } from "../../generated/CoverageStage";
import type { CoverageUnit } from "../../generated/CoverageUnit";
import type { FindingCategory } from "../../generated/FindingCategory";
import type { FindingFate } from "../../generated/FindingFate";
import type { FindingView } from "../../generated/FindingView";
import type { Level } from "../../generated/Level";
import type { MarkState } from "../../generated/MarkState";
import type { ModelTier } from "../../generated/ModelTier";
import type { Sureness } from "../../generated/Sureness";
import type { WholeBook } from "../../generated/WholeBook";

export const VIEWS: [FindingView, string][] = [
  ["with_author", "要和作者谈的"],
  ["by_chapter", "逐章要改的"],
  ["batch", "机械类可批量"],
];

export const CATEGORIES: Record<FindingCategory, string> = {
  typo: "错别字",
  wording: "用词和语法",
  punctuation: "标点和数字",
  format: "体例",
  naming: "称谓和名称",
  plot: "情节和逻辑",
  timeline: "时间",
  character: "人物设定",
  fact: "事实存疑",
  other: "其他",
};

export const SURENESS: Record<Sureness, string> = {
  certain: "确定",
  likely: "多半是",
  doubt: "存疑",
};

/** 没有转成批注的发现，现在是什么样。 */
export const FATES: Record<FindingFate, string> = {
  open: "还没有定去向",
  landed: "已落到稿件上",
  merged: "并进了别的一条",
  dropped: "舍弃了",
  listed: "只列在报告里",
  collate: "待对底本",
  withdrawn: "稿件改动后不成立",
};

export const MARK_STATES: Record<MarkState, string> = {
  open: "待处置",
  accepted: "已接受",
  rejected: "已拒绝",
  resolved: "已处理",
};

export const STAGES: Record<CoverageStage, string> = {
  local_check: "本地规则检查",
  recheck: "模型复审",
  close_check: "分段细查",
  read: "通读：段落已读",
  cross_check: "跨卷疑点已核",
  reconcile: "汇总和回读核对",
};

export const UNITS: Record<CoverageUnit, string> = {
  paragraph: "段",
  chapter: "章",
  volume: "卷",
  manuscript: "部",
};

export const WHOLE: Record<WholeBook, string> = {
  none: "还没有通读全书的结论",
  read: "通读全书",
  updated: "按改动更新",
  minor_kept: "小改沿用",
  kept_unchecked: "沿用旧稿结论，未复核",
};

export const LEVELS: Record<Level, string> = {
  original: "原貌保留",
  light: "轻度规范",
  contemporary: "当代标准",
};

export const TIERS: Record<ModelTier, string> = {
  low: "低档",
  medium: "中档",
  high: "高档",
};
