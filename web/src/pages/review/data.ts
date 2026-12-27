// 审阅页读的几份清单，和由它们算出来的数。每个数只在这里算一次，几处用同一份。

import { useEffect, useRef, useState } from "preact/hooks";
import type { ChapterCoverage } from "../../generated/ChapterCoverage";
import type { ChapterId } from "../../generated/ChapterId";
import type { CoverageState } from "../../generated/CoverageState";
import type { Cursor } from "../../generated/Cursor";
import type { Page } from "../../generated/Page";
import type { ReadOp } from "../../generated/ReadOp";
import type { ServiceError } from "../../generated/ServiceError";
import type { Reading } from "../../shell/cache";
import { COVERAGE } from "../../features/why/words";
import { toFailure } from "../../transport/host";

/** 这本书的审阅任务读到了什么地步。任务分三组读。 */
export interface Reviews {
  /** 三组都读到、也核对成了，才能说“做完了”“还没有审过”“没有停下的”。 */
  whole: boolean;
  /** 没读成的那几组。 */
  failed: { op: ReadOp; error: ServiceError }[];
}

export interface All<Item> {
  items: readonly Item[];
  unreadable: number;
  /** 读到底了。 */
  whole: boolean;
  error: ServiceError | undefined;
  /** 后面某一页没读成时才有：从断的地方接着读。头一页的错归缓存去重新核对。 */
  again?: (() => void) | undefined;
}

/**
 * 整份清单。头一页一到就先给出来，后面的接着读；变了重读的时候，读完以前手里的旧份照摆，
 * 处置一条不会让整页闪空。切换看法只在手里这份上挑，不再问服务。
 */
export function useAll<Item>(
  first: Reading<Page<Item>>,
  read: (
    after: Cursor,
  ) => Promise<{ value: Page<Item>; version: unknown } | undefined>,
): All<Item> | undefined {
  const { value, version, error } = first;
  const [kept, setKept] = useState<All<Item>>();
  const [tries, setTries] = useState(0);
  // 读到哪里了。同一份头一页再来读的时候，从这里接着。
  const sofar = useRef<{
    from: Page<Item>;
    items: Item[];
    unreadable: number;
    next: Cursor | null;
  }>(undefined);
  useEffect(() => {
    if (!value) return;
    if (sofar.current?.from !== value) {
      sofar.current = {
        from: value,
        items: [...value.items],
        unreadable: value.unreadable.length,
        next: value.next,
      };
    }
    const at = sofar.current;
    let current = true;
    const give = (failed?: ServiceError) => {
      const whole = !at.next;
      setKept((last) =>
        !whole && !failed && last?.whole
          ? last
          : {
              items: [...at.items],
              unreadable: at.unreadable,
              whole,
              error: failed,
            },
      );
    };
    const readOn = async () => {
      give();
      while (at.next && current) {
        const page = await read(at.next);
        // 换了一份头一页，或者读到一半变了（头一页会跟着换）：那时再从头来。
        if (!current || page?.version !== version) return;
        at.items.push(...page!.value.items);
        at.unreadable += page!.value.unreadable.length;
        at.next = page!.value.next;
        give();
      }
    };
    readOn().catch((caught) => current && give(toFailure(caught).error));
    return () => {
      current = false;
    };
  }, [value, tries]);
  // 头一页没核对成：手里有旧份的照摆，同时说清楚。
  if (error) {
    const held = kept ?? { items: [], unreadable: 0, whole: false };
    return { ...held, error, again: undefined };
  }
  return kept?.error ? { ...kept, again: () => setTries(tries + 1) } : kept;
}

export type ChapterState = "done" | "gap" | "none";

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
  const all = statesOf(chapter);
  if (all.every((one) => one === "unchecked")) return "none";
  return all.some((one) => NOT_CHECKED.includes(one)) ? "gap" : "done";
}

export const CHAPTER_STATES: Record<ChapterState, string> = {
  done: COVERAGE.checked,
  gap: "有缺口",
  none: COVERAGE.unchecked,
};

export const BEFORE_FIRST = "第一章以前";

/** 各章那一份清单。空的是头一页还没到。 */
export type Chapters = All<ChapterCoverage> | undefined;

/** 章号到篇名。清单还没读全时找不到的，不说成读不到。 */
export function titlesOf(chapters: Chapters): (id: ChapterId | null) => string {
  const all = new Map(chapters?.items.map((one) => [one.chapter, one.title]));
  const lost = chapters?.whole
    ? "（这一章读不到标题）"
    : "（这一章的篇名还没读到）";
  return (id) => (id === null ? BEFORE_FIRST : (all.get(id) ?? lost));
}

/** 读到的里面有几章、审完了几章。“第一章以前”不算一章。 */
export function progressOf(chapters: readonly ChapterCoverage[]) {
  const all = chapters.filter((one) => one.chapter !== null);
  const done = all.filter((one) => chapterState(one) === "done").length;
  return { all, done };
}

/** 审到几章了。清单没读到底时不报“几章里的几章”：没读到的不能算审完。 */
export function progressWords(chapters: Chapters): string {
  const { all, done } = progressOf(chapters?.items ?? []);
  if (chapters?.whole) return `已审 ${done} / ${all.length} 章`;
  const short = chapters?.error ? "各章没有读全" : "各章还在读";
  return all.length === 0 ? short : `${short}，读到的里面已审 ${done} 章`;
}
