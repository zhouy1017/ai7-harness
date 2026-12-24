/**
 * 段内的一段文字，`start..end`，按 UTF-16 码元数，左闭右开。
 *
 * JavaScript 的字符串本来就按 UTF-16 码元计数，所以选区偏移不用换算。
 * 前端只核对位置、按位置取文字；扩到完整的字、标记随编辑移动、引文查找和新旧段落比对都由服务算
 * （`crates/ai7-text`，规则见它的包文档）。
 */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** 位置不能用的原因，和 `ai7_text::PositionError` 的错误码一致。 */
export type PositionError = "reversed" | "out_of_bounds" | "splits_surrogate";

/** 核对位置。能用就返回 `undefined`；不自动修正。几种毛病都有时报最前面的一种。 */
export function checkRange(
  text: string,
  { start, end }: TextRange,
): PositionError | undefined {
  if (start > end) return "reversed";
  const inside = (at: number) =>
    Number.isInteger(at) && at >= 0 && at <= text.length;
  if (!inside(start) || !inside(end)) return "out_of_bounds";
  if (splitsSurrogate(text, start) || splitsSurrogate(text, end)) {
    return "splits_surrogate";
  }
  return undefined;
}

/** 这段位置上的文字。位置不能用时抛 `RangeError`，说明里只有错误码。 */
export function sliceRange(text: string, range: TextRange): string {
  const error = checkRange(text, range);
  if (error) throw new RangeError(error);
  return text.slice(range.start, range.end);
}

function splitsSurrogate(text: string, at: number): boolean {
  const high = text.charCodeAt(at - 1);
  const low = text.charCodeAt(at);
  return high >= 0xd800 && high < 0xdc00 && low >= 0xdc00 && low < 0xe000;
}
