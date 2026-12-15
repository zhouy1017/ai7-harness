import type { ReviewQuotationProjection, ReviewQuotationReason } from './protocol/review-quotation.js';

/** The words every surface says about a quotation that is not verbatim (Issue #1862): the card, the report and its files. */

export const QUOTATION_WITHHELD = '（未能逐字定位）';
export const QUOTATION_CHECK_LABEL = '原文核对';
export const QUOTATION_CONTEXT_LABEL = '所在段落（上下文，非引文）';

const UNLOCATED: Readonly<Record<Exclude<ReviewQuotationReason, 'repeated' | 'not-in-text'>, string>> = {
  'revision-missing': '所审的稿件版本已无法读取，未列出原文',
  'block-missing': '所审版本中找不到这一段，未列出原文',
  'range-invalid': '记录的位置与所审版本不符，未列出原文',
  'record-missing': '找不到这条发现的记录，未列出原文',
};

/** 「第 2 段第 1、3 处」 for each paragraph, in manuscript order. */
function places(quotation: ReviewQuotationProjection): string {
  const byPosition = new Map<number, number[]>();
  for (const place of quotation.places ?? []) byPosition.set(place.position, [...(byPosition.get(place.position) ?? []), place.occurrence]);
  return [...byPosition].map(([position, occurrences]) => `第 ${position} 段第 ${occurrences.join('、')} 处`).join('；');
}

/** Why the words are not a settled quotation and what to do next, or `null` for a verbatim one that needs no remark. */
export function quotationLine(quotation: ReviewQuotationProjection): string | null {
  switch (quotation.level) {
    case 'verbatim': return quotation.punctuationAligned ? '标点以稿件为准。' : null;
    case 'candidates': {
      const listed = places(quotation), shown = quotation.places?.length ?? 0, total = quotation.placeCount ?? shown;
      if (listed === '') return '待选位置：稿件中有多处相同文字，尚未确定是哪一处；请到稿件中选定后再改。';
      // One known place is a search that could not cover every paragraph, so the place is still not settled.
      return `待选位置：${listed}${total > shown ? `，共 ${total} 处` : ''}；尚未确定是哪一处，请到稿件中选定后再改。`;
    }
    case 'context': return '只能定位到这一段；审阅写出的文字与稿件不一致，没有列为原文。请看上下文或重新审阅这一段。';
    case 'unlocated': return `${UNLOCATED[quotation.reason as keyof typeof UNLOCATED] ?? '未能在稿件中定位，未列出原文'}；请在当前稿件中查找，或重新审阅。`;
  }
}

/** A proposal held by the Book's rules or a decision at this place (Issue #1863), beside and apart from any 原文核对 line. */
export function reviewConstraintLine(reason: string): string {
  return `本书规则与本处决定：${reason}`;
}

/** A proposal kept as words when its place is not settled; it is never an Apply. */
export function withheldReplacementLine(replacement: string): string {
  return `（建议改法：${replacement.length === 0 ? '删去这段文字' : `改为「${replacement}」`}；选定位置前不能直接应用）`;
}

/** The four levels as one line; they add up to the rows counted. */
export function quotationCountsLine(levels: ReadonlyArray<ReviewQuotationProjection['level']>): string {
  const count = (level: ReviewQuotationProjection['level']): number => levels.filter((entry) => entry === level).length;
  return `原文核对：逐字一致 ${count('verbatim')} 条 · 待选位置 ${count('candidates')} 条 · 只定位到段落 ${count('context')} 条 · 未能定位 ${count('unlocated')} 条`;
}
