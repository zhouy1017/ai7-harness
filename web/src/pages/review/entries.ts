// 批注总览里列的：审阅的每一条发现，和稿件里没有对应发现的标记（作者的批注和修订，编辑加的批注、备注、
// 高亮）。同一条既是发现又转成了标记的，只列发现那一条。

import { useMemo } from "preact/hooks";
import type { ChapterId } from "../../generated/ChapterId";
import type { Finding } from "../../generated/Finding";
import type { FindingId } from "../../generated/FindingId";
import type { FindingView } from "../../generated/FindingView";
import type { Mark } from "../../generated/Mark";
import type { MarkFilter } from "../../generated/MarkFilter";
import type { OutlineItem } from "../../generated/OutlineItem";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Position } from "../../generated/Position";
import type { Shown } from "../manuscript/document";
import { type Got, inHand, type List, whole } from "./reads";

/** 全书的标记都要，不筛。没经过复审的服务另外给，不在里面。 */
export const EVERY_MARK: MarkFilter = { states: [], kinds: [], origins: [] };

export type Entry = {
  key: string;
  /** 章号；`front` 是第一章以前，`lost` 是没能定位的。 */
  chapter: string;
  /** 在稿件里的哪一处。认不准的空着。 */
  at: Position | null;
} & (
  { finding: Finding; mark?: undefined } | { mark: Mark; finding?: undefined }
);

/** 并掉的、舍弃的、不成立了的：哪一种看法里都没有，去向照样查得到。 */
export const isGone = ({ views }: Finding): boolean => views.length === 0;

const ofFinding = (finding: Finding): Entry => ({
  key: `finding ${finding.id}`,
  chapter: finding.chapter ?? (finding.seen ? "front" : "lost"),
  at: finding.seen?.at ?? null,
  finding,
});

/** 在不在这种看法里。没有对应发现的标记都在“逐章要改的”里。 */
export const inView = (view: FindingView, { finding }: Entry): boolean =>
  finding ? finding.views.includes(view) : view === "by_chapter";

/** 稿件里的各段是第几段、在哪一章。脚注、尾注照引它的那一段算。 */
function placesIn(
  paragraphs: readonly Shown[],
  outline: readonly OutlineItem[],
) {
  const starts = new Map(
    outline.flatMap(({ paragraph, chapter }) =>
      chapter ? [[paragraph, chapter] as const] : [],
    ),
  );
  const places = new Map<ParagraphId, { nth: number; chapter: string }>();
  let chapter: ChapterId | "front" = "front";
  for (const [nth, { id, part, anchors }] of paragraphs.entries()) {
    if (part !== "body") continue;
    chapter = starts.get(id) ?? chapter;
    places.set(id, { nth, chapter });
    for (const one of anchors) {
      if (one.what === "note") places.set(one.note, { nth, chapter });
    }
  }
  return places;
}

export interface Entries {
  all: readonly Entry[];
  /** 没有对应发现的标记，已经在 `all` 里。 */
  extra: readonly Mark[];
  /** 稿件里的标记读全了，`extra` 一条不缺。 */
  marked: boolean;
}

export function useEntries(
  findings: Got<List<Finding>>,
  marks: Got<List<Mark>>,
  /** `extraOf` 给的。 */
  own: readonly Mark[],
  outline: Got<List<OutlineItem>>,
  paragraphs: readonly Shown[],
): Entries {
  return useMemo(() => {
    const found = inHand(findings)?.value.items ?? [];
    const starts = inHand(outline)?.value.items;
    const ready = own.length === 0 || (!!starts && paragraphs.length > 0);
    const extra = ready ? own : [];
    const places = placesIn(paragraphs, starts ?? []);
    const placeOf = ({ paragraph, start }: Position) => {
      const nth = places.get(paragraph)?.nth;
      return nth === undefined ? undefined : ([nth, start] as const);
    };

    // 两份各自都照稿件先后，合成一份还照先后。没定住位置的跟着它前面那一条。
    const all: Entry[] = [];
    let next = 0;
    const takeUntil = (at?: Position) => {
      const to = at && placeOf(at);
      if (at && !to) return;
      for (; next < extra.length; next += 1) {
        const mark = extra[next]!;
        const from = placeOf(mark.position);
        if (to && (!from || from[0] > to[0])) return;
        if (to && from![0] === to[0] && from![1] >= to[1]) return;
        all.push({
          key: `mark ${mark.id}`,
          chapter: places.get(mark.position.paragraph)?.chapter ?? "lost",
          at: from && mark.placed ? mark.position : null,
          mark,
        });
      }
    };
    for (const one of found) {
      takeUntil(one.seen?.at);
      all.push(ofFinding(one));
    }
    takeUntil();
    return {
      all,
      extra,
      marked: ready && whole(marks) && (own.length === 0 || whole(outline)),
    };
  }, [findings, marks, own, outline, paragraphs]);
}

const takenBy = (findings: Got<List<Finding>>) =>
  new Set(
    (inHand(findings)?.value.items ?? [])
      .filter((one) => !isGone(one))
      .map(({ mark }) => mark),
  );

/**
 * 从发现转来的标记里，有没有手里还对不上是哪条发现的：发现没读全，或者正好那一条读不出来。有就说不准另有
 * 几条标记，也就加不出准数。
 */
export function undecided(
  findings: Got<List<Finding>>,
  marks: Got<List<Mark>>,
): boolean {
  if (findings.state === "sure") return false;
  const taken = takenBy(findings);
  return (inHand(marks)?.value.items ?? []).some(
    ({ id, finding }) => finding !== null && !taken.has(id),
  );
}

/** 没有对应发现的标记。发现还没读全的，凡是从发现转来的先不算：它那条发现可能还在后面。 */
export function extraOf(
  findings: Got<List<Finding>>,
  marks: Got<List<Mark>>,
): readonly Mark[] {
  const taken = takenBy(findings);
  const all = whole(findings);
  return (inHand(marks)?.value.items ?? []).filter(
    ({ id, finding }) => !taken.has(id) && (finding === null || all),
  );
}

/** 同一句里的几条。`sentence` 空着的是各是各的。 */
export interface Same {
  key: string;
  sentence: string;
  list: Entry[];
}

export interface ChapterGroup {
  chapter: string;
  groups: Same[];
}

const indexes = new WeakMap<
  readonly Finding[],
  ReadonlyMap<FindingId, Finding>
>();

/** 手里这一份发现里，这个号的那一条。没有读到的空着。 */
export function findingOf(
  findings: Got<List<Finding>>,
  id: FindingId,
): Finding | undefined {
  const items = inHand(findings)?.value.items;
  if (!items) return undefined;
  let index = indexes.get(items);
  if (!index) {
    indexes.set(items, (index = new Map(items.map((one) => [one.id, one]))));
  }
  return index.get(id);
}

const ENDS = /[。！？]/;

/** 一段里各句到哪里为止（不含）。整段只走一遍。 */
function endsOf(text: string): number[] {
  const { length } = text;
  const ends: number[] = [];
  for (let at = 0; at < length; at += 1) {
    if (ENDS.test(text[at]!)) ends.push(at + 1);
  }
  if (ends.at(-1) !== length) ends.push(length);
  return ends;
}

/** `ends` 里头一个比 `at` 大的是第几个；都不比它大的，是最后一个。 */
function sentenceAt(ends: readonly number[], at: number): number {
  let low = 0;
  let high = ends.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ends[middle]! > at) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * 按章分组，再把落在同一句里的合成一组，中间隔着别的句子也合，那一句只引一次。章和条都照稿件先后。
 * 不同的段里一样的字不合；正文还没装好的、没定住位置的，各是各的。
 *
 * 一段里的句子只断一次：一段里几百条，不能每一条都把整段重扫一遍（FR-REV-059）。
 */
export function grouped(
  all: readonly Entry[],
  texts: ReadonlyMap<string, string>,
): ChapterGroup[] {
  const chapters = new Map<string, Map<string, Same>>();
  const cut = new Map<ParagraphId, readonly number[]>();
  for (const one of all) {
    let { key } = one;
    let sentence = "";
    const text = one.at && texts.get(one.at.paragraph);
    if (one.at && text) {
      const { paragraph, start } = one.at;
      let ends = cut.get(paragraph);
      if (!ends) cut.set(paragraph, (ends = endsOf(text)));
      const nth = sentenceAt(ends, start);
      const from = nth > 0 ? ends[nth - 1]! : 0;
      key = `${paragraph}:${from}`;
      sentence = text.slice(from, ends[nth]);
    }
    let groups = chapters.get(one.chapter);
    if (!groups) chapters.set(one.chapter, (groups = new Map()));
    const same = groups.get(key);
    if (same) same.list.push(one);
    else groups.set(key, { key, sentence, list: [one] });
  }
  return [...chapters].map(([chapter, groups]) => ({
    chapter,
    groups: [...groups.values()],
  }));
}

/** 先摆够 `few` 条，一组不拆开，所以可能多出几条。`count` 是一共摆了几条。 */
export function firstFew(all: readonly ChapterGroup[], few: number) {
  let count = 0;
  const shown: ChapterGroup[] = [];
  for (const { chapter, groups } of all) {
    const some: Same[] = [];
    for (const one of groups) {
      if (count >= few) break;
      some.push(one);
      count += one.list.length;
    }
    if (some.length > 0) shown.push({ chapter, groups: some });
  }
  return { shown, count };
}
