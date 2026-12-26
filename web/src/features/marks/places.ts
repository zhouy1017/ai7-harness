// 点下按钮时记住的几处，到真写的时候稿件可能又动过：还认得准就跟过去，认不准就说不准，不猜。

import type { ParagraphId } from "../../generated/ParagraphId";
import type { HalfPlace } from "../../pages/manuscript/localDrafts";
import { difference } from "../../pages/manuscript/merging";

/** 这一处有没有选着字。没有的只是一个光标。 */
export const hasText = ({ position }: Pick<HalfPlace, "position">): boolean =>
  position.start !== position.end;

/**
 * 这几处现在在哪里，`textOf` 是各段现在的字。那一段一个字没变，或者只在选着的字前面、后面变过，
 * 才认得准。有一处认不准，就都没有：一条批注不能只加上一半。
 */
export function placesNow(
  places: readonly HalfPlace[],
  textOf: (paragraph: ParagraphId) => string | undefined,
): readonly HalfPlace[] | undefined {
  const now = places.map((one) => placeNow(one, textOf));
  return now.length > 0 && now.every((one) => !!one) ? now : undefined;
}

function placeNow(
  place: HalfPlace,
  textOf: (paragraph: ParagraphId) => string | undefined,
): HalfPlace | undefined {
  const { paragraph, start, end } = place.position;
  const whole = textOf(paragraph);
  if (whole === undefined) return undefined;
  if (whole === place.whole) return place;
  const change = difference(place.whole, whole);
  // 只是一个光标的，紧挨着它的字变了就说不准是在哪一边。
  const near = hasText(place) ? 0 : 1;
  if (change.start >= end + near) return { ...place, whole };
  if (change.end > start - near) return undefined;
  const by = whole.length - place.whole.length;
  const position = { paragraph, start: start + by, end: end + by };
  return { ...place, whole, position };
}
