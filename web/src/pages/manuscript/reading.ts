import type { DataVersion } from "../../generated/DataVersion";
import type { Paragraph } from "../../generated/Paragraph";
import type { ParagraphPage } from "../../generated/ParagraphPage";
import type { Part } from "../../generated/Part";
import { toFailure } from "../../transport/host";
import type { Shown } from "./document";

/** 一次最多几页在路上。服务给每本书备着四条读的连接。 */
const AT_ONCE = 4;
/** 服务一页最多给这么多段。给满了，下一页多半也是这么多。 */
const FULL = 1000;
const PARTS = ["body", "footnote", "endnote"] as const;

export interface PageRead {
  value: ParagraphPage;
  version: DataVersion;
}

export interface Saved {
  all: Shown[];
  version: DataVersion;
}

/**
 * 读一部稿件的全部段落，不等前一页读完就要下一页。脚注、尾注每次都读：正文里没有号码，也可能有
 * 留下的注文。`first` 是已经读到的正文第一页。
 *
 * 一页给几段由服务定，猜错了只是多要一次：每一段按它是第几段放，不按先来后到放。各页的版本、总数
 * 有一个不一样，或者中间 `broken` 了，就什么也不返回，读到的都不能用。
 */
export async function readWhole(
  ask: (part: Part, skip: number) => Promise<PageRead>,
  broken: () => boolean,
  first?: PageRead,
): Promise<Saved | undefined> {
  const heads = await Promise.all(
    PARTS.map((part) => (part === "body" && first ? first : ask(part, 0))),
  );
  const { version } = heads[0]!;
  let torn = broken() || heads.some((head) => head.version !== version);
  const all: Shown[] = [];
  for (const [nth, part] of PARTS.entries()) {
    const { total, paragraphs } = heads[nth]!.value;
    const found = new Array<Paragraph>(total);
    /** 从第 `skip` 段起放好，返回放到了哪里。一段也没给的，再要也还是没有。 */
    const place = (skip: number, page: readonly Paragraph[]): number => {
      if (page.length === 0 && skip < total) throw toFailure("稿件少了几段");
      page.forEach((one, at) => (found[skip + at] = one));
      return skip + page.length;
    };
    /** 从这里起还没有人去要。 */
    let next = place(0, paragraphs);
    /** 上一页给了几段。 */
    let given = paragraphs.length;
    const work = async (): Promise<void> => {
      while (!torn && next < total) {
        let at = next;
        // 剩下的照上一页那么多就装得下，便一次要完：为猜得保守另要一页尾巴，是白跑一趟。
        const end = total - at <= given ? total : at + guess(given);
        next = end;
        while (!torn && at < end) {
          const page = await ask(part, at);
          torn ||=
            broken() || page.version !== version || page.value.total !== total;
          if (torn) return;
          const to = place(at, page.value.paragraphs);
          if (to < total) given = to - at;
          // 给得比猜的多，后面又还没有人去要，就不用再要一遍。
          if (next === end && to > end) next = to;
          at = to;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: AT_ONCE }, work));
    } catch (caught) {
      // 有一页没读成，别的也不用再要了。
      torn = true;
      throw caught;
    }
    if (torn) return undefined;
    for (const one of found) all.push(shown(one, part));
  }
  return { all, version };
}

/** 照这一页猜下一页有几段。没给满的是字多，各页有多有少，少猜一点，省得为差几段再要一整页。 */
const guess = (count: number): number =>
  count >= FULL ? count : Math.max(1, Math.floor(count * 0.9));

function shown(
  { id, text, level, anchors, cell }: Paragraph,
  part: Part,
): Shown {
  return { id, text, level, anchors, cell, part };
}
