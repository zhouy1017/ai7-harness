import type { BookId } from "../generated/BookId";
import type { MarkFilter } from "../generated/MarkFilter";
import type { ParagraphId } from "../generated/ParagraphId";

/** 读到哪一行：这一段的第几个字所在的那一行，和它离窗口上边多高。 */
export interface ReadingPlace {
  paragraph: ParagraphId;
  at: number;
  top: number;
}

/**
 * 每本书上次看成什么样子：在哪个工作区、读到哪里、右栏开着哪一样、标记栏怎么筛。
 *
 * 只记在这台电脑上，不进库，也就不进备份（FR-SET-023）。只有编号、位置和选项，没有稿件里的字。
 */
export interface Remembered {
  page?: string;
  place?: ReadingPlace;
  side?: string;
  marks?: { scope: string; filter: MarkFilter };
}

const FORMAT = 1;
const keyOf = (book: BookId): string => `ai7-book ${book}`;

/** 没有记过、读不懂的，都是空的。用的人还要自己核对里面的名字现在有没有。 */
export function recall(book: BookId): Remembered {
  try {
    const found = JSON.parse(localStorage.getItem(keyOf(book)) ?? "null");
    if (found?.format !== FORMAT) return {};
    const { page, place, side, marks } = found;
    const { states, kinds, origins } = marks?.filter ?? {};
    const filtered = [states, kinds, origins].every(Array.isArray);
    return {
      page,
      side,
      place: Number.isFinite(place?.at + place?.top) ? place : undefined,
      marks: filtered ? marks : undefined,
    };
  } catch {
    return {};
  }
}

/** 改记这几样，别的照旧。存不了就算了，下次从头看起。 */
export function remember(book: BookId, change: Remembered): void {
  try {
    const all = { format: FORMAT, ...recall(book), ...change };
    localStorage.setItem(keyOf(book), JSON.stringify(all));
  } catch {
    // 存不下。
  }
}
