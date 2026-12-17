import { MAX_REPLACEMENT_GRAPHEMES, MAX_SEARCH_QUERY_GRAPHEMES } from '../shared/protocol.js';
import { graphemesOf } from '../shared/mark-anchor.js';

// 全稿查找与替换's words and limits (ADR 0096 §3; Issue #1177): one value in the service and the surface, counted as the service
// counts it — in graphemes — and a result set an edit made old stays on screen, read as past.

export const SEARCH_QUERY_LIMIT_LINE = `请输入 1–${MAX_SEARCH_QUERY_GRAPHEMES} 个字的查找文字。`;
export const REPLACEMENT_LIMIT_LINE = `替换文字最多 ${MAX_REPLACEMENT_GRAPHEMES} 个字。`;
export const SEARCH_STALE_LINE = '稿件已变化；以下结果已过时，请重新查找。';

/** Why the query is not sent, or `null` when it is within the service's own limit. */
export function searchQueryRefusal(query: string): string | null {
  const length = graphemesOf(query).length;
  return length === 0 || length > MAX_SEARCH_QUERY_GRAPHEMES ? SEARCH_QUERY_LIMIT_LINE : null;
}

/** Why the replacement is not sent, or `null` when it is within the service's own limit; an empty replacement deletes. */
export function replacementRefusal(replacement: string): string | null {
  return graphemesOf(replacement).length > MAX_REPLACEMENT_GRAPHEMES ? REPLACEMENT_LIMIT_LINE : null;
}

// 大纲 / 查找 / 替换 (Issue #1409): the panel's own words.
export const OUTLINE_EMPTY_LINE = '当前稿件尚未设置章节标题。可在正文中将章节名段落设为「1 级标题 / 2 级标题」以生成结构大纲。';
export const outlineNoMatchLine = (query: string): string => `没有标题含有「${query}」的章节。`;
export const REPLACE_NOTHING_LINE = '没有可替换的匹配。';
export const REPLACE_SAME_LINE = '替换文字与查找文字相同。';
export const REPLACE_LAST_LINE = '已替换当前处；没有更多匹配。';
export const searchHitsTitle = (count: number): string => `查找命中 ${count.toLocaleString('zh-CN')} 处`;
export const replaceAllLabel = (count: number | null): string => count === null ? '全部替换' : `全部替换（${count.toLocaleString('zh-CN')} 处）`;

/** How much of the paragraph one result shows: enough to tell the places apart, short enough for several to be seen at once. */
const EXCERPT_BEFORE = 8;
const EXCERPT_AFTER = 40;

/**
 * The words around one match (Issue #1958): the service's context may be the whole paragraph, which filled the panel with one
 * result. `fromGrapheme` is the match's place in its paragraph; where the service cut the beginning off, the match is the one
 * nearest the middle of what it kept.
 */
export function searchResultExcerpt(context: string, query: string, fromGrapheme: number): string {
  const text = graphemesOf(context);
  const size = graphemesOf(query).length;
  const starts = text.flatMap((_, at) => size > 0 && text.slice(at, at + size).join('') === query ? [at] : []);
  const middle = (text.length - size) / 2;
  const at = !context.startsWith('…') && starts.includes(fromGrapheme) ? fromGrapheme
    : starts.reduce<number | undefined>((best, start) => best === undefined || Math.abs(start - middle) < Math.abs(best - middle) ? start : best, undefined);
  if (at === undefined) return context;
  const from = Math.max(0, at - EXCERPT_BEFORE);
  const to = Math.min(text.length, at + size + EXCERPT_AFTER);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).join('')}${to < text.length ? '…' : ''}`;
}

/** A result's context with each occurrence of the query marked, for `<mark class="search-match-highlight">`. */
export function searchContextParts(context: string, query: string): Array<{ readonly text: string; readonly match: boolean }> {
  if (query.length === 0) return [{ text: context, match: false }];
  const parts: Array<{ text: string; match: boolean }> = [];
  let at = 0;
  for (let found = context.indexOf(query); found !== -1; found = context.indexOf(query, at)) {
    if (found > at) parts.push({ text: context.slice(at, found), match: false });
    parts.push({ text: query, match: true });
    at = found + query.length;
  }
  if (at < context.length || parts.length === 0) parts.push({ text: context.slice(at), match: false });
  return parts;
}
