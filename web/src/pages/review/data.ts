// 由读到的几份清单算出来的数和说法。每个数只在这里算一次，几处用同一份。

import type { ChapterCoverage } from "../../generated/ChapterCoverage";
import type { ChapterId } from "../../generated/ChapterId";
import type { CoverageState } from "../../generated/CoverageState";
import { COVERAGE } from "../../features/why/words";
import { doubted, type Got, inHand, type List } from "./reads";

export type Chapters = Got<List<ChapterCoverage>>;

/** `skipped` 是整章都不用查。 */
export type ChapterState = "done" | "gap" | "none" | "skipped";

/** 这几种都算还没有查到，不能写成“审完”。 */
const NOT_CHECKED: readonly CoverageState[] = [
  "unchecked",
  "changed",
  "low",
  "kept_unchecked",
  "refused",
  "unknown",
  "unplaced",
  "not_read_whole",
  "to_recheck",
];

export function statesOf({ stages }: ChapterCoverage): CoverageState[] {
  const all = stages.flatMap(({ counts }) =>
    counts.filter(({ count }) => count > 0).map(({ state }) => state),
  );
  return [...new Set(all)];
}

export function chapterState(chapter: ChapterCoverage): ChapterState {
  const states = statesOf(chapter);
  const all = states.filter((one) => one !== "skipped");
  if (all.length === 0 && states.length > 0) return "skipped";
  if (all.every((one) => one === "unchecked")) return "none";
  return all.some((one) => NOT_CHECKED.includes(one)) ? "gap" : "done";
}

export const CHAPTER_STATES: Record<ChapterState, string> = {
  done: COVERAGE.checked,
  gap: "有缺口",
  none: COVERAGE.unchecked,
  skipped: COVERAGE.skipped,
};

const NO_TITLE = "（无标题）";

/** 章号到篇名。`find` 没读到的是空的；`of` 摆在条目和缺口上，没读到的说清是还没读到，还是真的没有。 */
export function titlesOf(chapters: Chapters) {
  const all = new Map(
    inHand(chapters)?.value.items.map((one) => [
      one.chapter,
      one.title ?? NO_TITLE,
    ]),
  );
  const lost =
    chapters.state === "sure"
      ? "（稿件里找不到这一章）"
      : "（这一章的篇名还没读到）";
  const find = (id: ChapterId | null) =>
    id === null ? "第一章以前" : all.get(id);
  return { find, of: (id: ChapterId | null) => find(id) ?? lost };
}

/** 手里有几章、要查几章、审完了几章。“第一章以前”不算一章。 */
export function progressOf(chapters: Chapters) {
  const items = inHand(chapters)?.value.items ?? [];
  const all = items.filter((one) => one.chapter !== null);
  const states = all.map(chapterState);
  const done = states.filter((one) => one === "done").length;
  const skipped = states.filter((one) => one === "skipped").length;
  return { all, done, need: all.length - skipped, skipped };
}

/** 审到几章了。只有读全、核对过、一章不缺，才说“几章里的几章”；别的情形连同缘故一起说。 */
export function progressWords(chapters: Chapters): string {
  if (chapters.state === "reading") return "各章还在读";
  if (chapters.state === "failed") return "各章没有读出来";
  const { need, done, skipped } = progressOf(chapters);
  const whole = `已审 ${done} / ${need} 章${skipped > 0 ? `，另有 ${skipped} 章不用查` : ""}`;
  if (chapters.state === "sure") return whole;
  const old = doubted(chapters, "stale", "changed") ? "上一次读到：" : "";
  const { lost } = chapters.held;
  const without = lost > 0 ? `（有 ${lost} 章读不出来）` : "";
  const short = doubted(chapters, "broken")
    ? "各章没有读全"
    : doubted(chapters, "more")
      ? "各章还在读"
      : undefined;
  const says = short
    ? `${short}${need > 0 ? `，读到的 ${need} 章里已审 ${done} 章` : ""}`
    : lost > 0
      ? `读得出来的 ${need} 章里已审 ${done} 章`
      : whole;
  return old + says + without;
}
