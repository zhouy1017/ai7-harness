import type { ModelTier } from "../../generated/ModelTier";
import type { ReviewScope } from "../../generated/ReviewScope";
import type { TaskGroup } from "../../generated/TaskGroup";
import type { Track } from "../../generated/Track";
import type { UsageKind } from "../../generated/UsageKind";

/** 三组的标题和空着时说的话。按界面样稿的先后：要处理的在前。 */
export const GROUPS: readonly [TaskGroup, string, string][] = [
  ["needs_editor", "需要我处理", "没有要你处理的事。"],
  ["running", "进行中", "现在没有在做的任务。"],
  ["finished", "已完成", "还没有做完的任务。"],
];

export const TIERS: Record<ModelTier, string> = {
  low: "低档",
  medium: "中档",
  high: "高档",
};

/** 这一次要读几章，写在开始审阅和补查的确认框里。 */
export const chaptersWords = (scope: ReviewScope): string =>
  scope.first
    ? `这本书还没有审过，要读 ${scope.reread} 章。`
    : `按改动更新 ${scope.updated} 章，重读 ${scope.reread} 章，其余 ${scope.kept} 章沿用。`;

export const TRACKS: Record<Track, string> = {
  direct: "用密钥接入",
  official_client: "用官方客户端",
};

export const USAGE: Record<UsageKind, string> = {
  sent_characters: "发出去的字数",
  received_characters: "收到的字数",
  thinking_characters: "思考的字数",
  fresh: "服务商计的新读量",
  cached: "服务商计的重读缓存量",
  output: "服务商计的输出量",
  searches: "搜索次数",
  elapsed_ms: "用时",
};
