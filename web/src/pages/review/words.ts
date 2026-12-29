// 审阅页自己的叫法。没做到的原因、任务和覆盖的状态名、按钮和下一步在 `features/why/words.ts`。

import type { CoverageStage } from "../../generated/CoverageStage";
import type { CoverageUnit } from "../../generated/CoverageUnit";
import type { FindingCategory } from "../../generated/FindingCategory";
import type { FindingFate } from "../../generated/FindingFate";
import type { FindingOrigin } from "../../generated/FindingOrigin";
import type { FindingView } from "../../generated/FindingView";
import type { Level } from "../../generated/Level";
import type { MarkOrigin } from "../../generated/MarkOrigin";
import type { MarkState } from "../../generated/MarkState";
import type { ModelTier } from "../../generated/ModelTier";
import type { Standing } from "../../generated/Standing";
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

/** 谁找到的。 */
export const ORIGINS: Record<FindingOrigin, string> = {
  rules: "本地规则",
  model: "模型",
};

/** 总览里挑来源的：没有对应发现的标记，还有编辑加的、作者带来的。 */
export const SOURCES: Record<FindingOrigin | MarkOrigin, string> = {
  ...ORIGINS,
  editor: "编辑",
  author: "作者",
};

/** 稿件改动以后，还要再看的那几条。照旧算数的不写。 */
export const STANDINGS: Record<Standing, string> = {
  keep: "",
  update: "稿件改过，这一条要再看一遍",
  redo: "稿件改动大，这一条要重新审",
};

/** 契约里空着只说没有比过，不猜会比成哪一种。 */
export const NOT_COMPARED = "稿件改过以后还没比过";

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
  read: "通读段落",
  cross_check: "跨卷疑点核对",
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

interface ReadWords {
  /** 拼在“没有核对成”“没有读全”前面。 */
  name: string;
  reading: string;
  /** 头一次就没读成。 */
  failed: string;
  /** 有几条读不出来。只有分页的清单会这样。 */
  lost: (count: number) => string;
}

const plain = (name: string, unit = "条"): ReadWords => ({
  name,
  reading: `正在读${name}…`,
  failed: `${name}没有读出来。`,
  lost: (count) => `有 ${count} ${unit}读不出来，没有算在里面。`,
});

/** 这一页用到的每一份读取怎么称呼。情形和按钮在 `say.tsx`。 */
export const READS = {
  reviews: {
    ...plain("这本书的审阅任务", "个任务"),
    lost: (count: number) => `有 ${count} 个任务读不出来，里面可能有审阅。`,
  },
  orders: {
    ...plain("停在哪一章", "步"),
    reading: "正在看停在哪一章…",
    lost: (count: number) => `有 ${count} 步读不出来，说不准停在哪一章。`,
  },
  brief: plain("审阅标准"),
  detail: plain("这一次按什么标准审"),
  preview: {
    ...plain("这一次要做多少"),
    reading: "正在算这一次要做多少…",
    failed: "这一次要做多少，没有算出来。",
  },
  schemes: plain("审阅方案"),
  chapters: plain("各章", "章"),
  whole: plain("全书查到了哪里"),
  gaps: plain("缺口", "处缺口"),
  findings: plain("批注", "条批注"),
  marks: plain("稿件里的标记", "条标记"),
  outline: {
    ...plain("各章从哪里开始", "章"),
    failed:
      "各章从哪里开始没有读出来，作者和编辑加的标记说不上在哪一章，先没有摆。",
  },
  counts: plain("条数"),
  unreviewed: {
    ...plain("旧版带来、没有经过复审的条数"),
    reading: "正在读旧版带来的有几条…",
    failed: "旧版带来、没有经过复审的有几条，没有读出来。",
  },
} satisfies Record<string, ReadWords>;
