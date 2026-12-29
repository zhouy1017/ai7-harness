// 文档页说的话。为什么没做到、任务状态这些在 `features/why/words.ts`，这里只有文档自己的。

import type { AffectedWhy } from "../../generated/AffectedWhy";
import type { Channel } from "../../generated/Channel";
import type { Conclusion } from "../../generated/Conclusion";
import type { DocumentGroup } from "../../generated/DocumentGroup";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { DocumentSource } from "../../generated/DocumentSource";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { Grade } from "../../generated/Grade";
import type { RiskLevel } from "../../generated/RiskLevel";
import { timeOf } from "../versions/state";

export const GROUPS: Record<DocumentGroup, string> = {
  report: "报告",
  author: "给作者",
  publicity: "宣传文案",
  sheet: "资料表",
};

export const KINDS: Record<DocumentKind, string> = {
  editorial_report: "审稿报告",
  author_report: "给作者的意见",
  itemized_report: "专项报告",
  press: "新闻稿",
  synopsis: "内容简介",
  author_bio: "作者简介",
  recommendation: "编辑推荐语",
  book_news: "书讯",
  outline: "给作者的提纲",
  cast_list: "人物表",
  settings_book: "设定集",
  recap: "前情提要",
  cover_copy: "封面文案",
  social_post: "社交媒体文案",
  chapter_synopsis: "分章梗概",
  custom: "本社定的文档",
};

/** “新建”里能写的，新闻稿在头一个（FR-DOC-064）。 */
export const WRITABLE: readonly DocumentKind[] = [
  "press",
  "synopsis",
  "author_bio",
  "recommendation",
  "book_news",
];

export const CHANNELS: Record<Channel, string> = {
  external: "对外",
  author: "给作者",
  tool: "给工具",
  internal: "对内",
};

export const SOURCES: Record<DocumentSource, string> = {
  ai7: "AI7 写的",
  editor: "我改的",
  restored: "恢复来的",
  legacy: "旧版带来的",
};

export const AFFECTED: Record<AffectedWhy, string> = {
  quote_changed: "引的原文改了",
  quote_gone: "引的原文已经不在稿件里",
  finding_withdrawn: "依据的那条发现不成立了",
  chapter_changed: "依据的那一章内容有变",
};

/** 标题清空了的，处处写成“没有标题”，不留一块空白。 */
export const titleOf = ({ title }: { title: string }): string =>
  title.trim() || "没有标题";

/** 分数都按十分之一分记（第 159 条），画出来除以十：885 是 88.5 分。 */
export const points = (tenths: number): string => String(tenths / 10);

/** 编辑填的分换成十分之一分。填到一位小数都收，再细的记不下，不替他约。 */
export function tenths(text: string): number | undefined {
  const plain = text.normalize("NFKC").replace("。", ".").trim();
  return /^\d{1,4}(\.\d)?$/.test(plain)
    ? Math.round(Number(plain) * 10)
    : undefined;
}

export const GRADES: Record<Grade, string> = {
  unfit: "不宜",
  weak: "薄弱",
  adequate: "合格",
  good: "优秀",
  outstanding: "卓越",
};

export const CONCLUSIONS: Record<Conclusion, string> = {
  recommend: "建议出版",
  revise_first: "修改后再议",
  postpone: "暂缓",
  decline: "不予出版",
};

export const RISKS: Record<RiskLevel, string> = {
  low: "低",
  medium: "中",
  high: "高",
};

/** 稿件改过的那一句。没有改动的没有。 */
export function standingFlag({
  standing,
}: DocumentSummary): string | undefined {
  if (standing === "current") return undefined;
  return standing === "minor_change" ? "有小改，不影响" : "此后稿件有改动";
}

export const roundWords = (round: number | null): string =>
  round === null ? "没有记下依据哪一稿" : `依据第 ${round} 稿`;

const whoOf = ({ audience, channel }: DocumentSummary): string =>
  `${audience ? `给${audience}看 · ` : ""}${CHANNELS[channel]}`;

/** 一篇怎么写，才不会和别的篇认错。 */
export interface Called {
  /** 篇名、给谁看、对内对外、第几版。 */
  whole: string;
  /** 有重名的，除了篇名还写些什么。没有重名的是空的。 */
  apart: string;
}

/** 给谁看、对内对外都一样的，写上什么时候改的；还一样的，写第几篇。 */
export function callAll(
  docs: readonly DocumentSummary[],
): Map<DocumentId, Called> {
  const groupBy = (keyOf: (one: DocumentSummary) => string) => {
    const groups = new Map<string, DocumentId[]>();
    for (const one of docs) {
      const key = keyOf(one);
      const group = groups.get(key);
      if (group) group.push(one.id);
      else groups.set(key, [one.id]);
    }
    return (one: DocumentSummary) => groups.get(keyOf(one))!;
  };
  const alike = groupBy((one) => JSON.stringify([titleOf(one), whoOf(one)]));
  const timed = (one: DocumentSummary): string =>
    alike(one).length > 1 ? ` · ${timeOf(one.changed_at)} 改过` : "";
  const twins = groupBy((one) =>
    JSON.stringify([titleOf(one), whoOf(one), timed(one)]),
  );
  const named = groupBy(titleOf);
  return new Map(
    docs.map((one) => {
      const same = twins(one);
      const nth =
        same.length > 1 ? ` · 一样的第 ${same.indexOf(one.id) + 1} 篇` : "";
      const about = `${whoOf(one)}${timed(one)}${nth}`;
      return [
        one.id,
        {
          whole: `${titleOf(one)} · ${about} · ${versionWords(one)}`,
          apart: named(one).length > 1 ? about : "",
        },
      ];
    }),
  );
}

const versionWords = ({ at }: DocumentSummary): string =>
  at.version === 0 ? "还没有写成" : `第 ${at.version} 版`;
