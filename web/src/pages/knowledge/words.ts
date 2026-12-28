import type { BriefWords } from "../../generated/BriefWords";
import type { Level } from "../../generated/Level";
import type { RuleCondition } from "../../generated/RuleCondition";
import type { RuleKind } from "../../generated/RuleKind";

/** 简报里编辑写的几项，按“体裁、年代与语体尺度、风格禁区、当前阶段”摆。 */
export const BRIEF_FIELDS: [keyof BriefWords, string][] = [
  ["genre", "作品体裁"],
  ["written_period", "写作年代"],
  ["story_period", "故事发生的年代"],
  ["register", "语体"],
  ["protected_style", "作者风格禁区（不要动的地方）"],
  ["stage", "当前阶段"],
];

export const LEVELS: Record<Level, string> = {
  original: "原貌保留",
  light: "轻度规范",
  contemporary: "当代标准",
};

export const KINDS: Record<
  RuleKind,
  { name: string; text: string; avoid: boolean }
> = {
  preference: { name: "偏好", text: "希望怎样写", avoid: false },
  keep: { name: "保留用法", text: "不要改的写法", avoid: false },
  word: { name: "词表条目", text: "推荐写法", avoid: true },
  name: { name: "术语", text: "既定写法", avoid: true },
};

export const CONDITIONS: Record<RuleCondition, string> = {
  has_dialogue: "有对白时",
  has_number: "有数字时",
  has_quotation: "有引文时",
  has_foreign: "有外文时",
  has_verse: "有诗词时",
  has_note: "有注时",
};
