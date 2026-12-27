import type { ModelTier } from "../../generated/ModelTier";
import type { TaskGroup } from "../../generated/TaskGroup";
import type { Track } from "../../generated/Track";
import type { UsageKind } from "../../generated/UsageKind";
import type { WorkKind } from "../../generated/WorkKind";

/** 三组的标题和空着时说的话。按界面样稿的先后：要处理的在前。 */
export const GROUPS: readonly [TaskGroup, string, string][] = [
  ["needs_editor", "需要我处理", "没有要你处理的事。"],
  ["running", "进行中", "现在没有在做的任务。"],
  ["finished", "已完成", "还没有做完的任务。"],
];

export const WORK: Record<WorkKind, string> = {
  local_check: "本机检查",
  recheck: "复审",
  close_check: "细读检查",
  scan: "专项查找",
  deep_read: "通读",
  reconcile: "全书对照",
  report: "写审稿报告",
  rewrite_selection: "改这段",
  ask: "回答提问",
  set_standard: "定审阅标准",
  build_archive: "整理全书资料",
  rewrite_comments: "改写批语",
  derived_document: "写文章",
  plan: "排计划",
};

export const TIERS: Record<ModelTier, string> = {
  low: "低档",
  medium: "中档",
  high: "高档",
};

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
