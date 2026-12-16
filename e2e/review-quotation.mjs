// The two admitted sample1 replays have several findings on one paragraph.
// Identify a single open mark without depending on finding order or note prefixes.
export function sampleFinding(findings, category, position, level) {
  const matches = findings.filter(f => f.categoryId === category && f.blockPosition === position && f.quotation?.level === level);
  const [item] = matches;
  if (matches.length !== 1 || !item.findingId || !item.markId || item.status !== 'pending' || item.markStatus !== 'open') return null;
  if (findings.some(f => f !== item && (f.findingId === item.findingId || f.markId === item.markId))) return null;
  if (level === 'context' && (item.quotation.reason !== 'not-in-text' || !item.quotation.context?.trim() || item.quote !== '')) return null;
  if (level !== 'verbatim' && (item.output !== 'annotation' || item.replacement !== null)) return null;
  return item;
}

// A correct quotation alone does not override a Book rule or a decision here.
export function applicableTypo(item) {
  return item?.categoryId === 'typos-and-usage' && item.status === 'pending' && item.output === 'change-suggestion' &&
    item.quotation?.level === 'verbatim' && !!item.quote && typeof item.replacement === 'string' &&
    !!item.markId && item.markStatus === 'open' && item.anchorState === 'exact' &&
    item.constraintReason === undefined && !item.originalApplyBlockedByRevision && !/^(?:【未联网核查】)*【锚点不唯一】/u.test(item.note);
}

// J-04's unpinned proposal is an annotation on the same two words as the pinned
// replacement. Check the reviewed places and the exact grapheme range before Apply.
export function secondOccurrence(text, pinned, candidate) {
  if (!applicableTypo(pinned) || pinned.quote !== '古怪' || pinned.replacement !== '奇怪' ||
      candidate?.quotation?.level !== 'candidates' || candidate.quotation.reason !== 'repeated' ||
      candidate.blockId !== pinned.blockId || candidate.markId === pinned.markId || candidate.findingId === pinned.findingId ||
      candidate.quote !== pinned.quote || candidate.output !== 'annotation' || candidate.replacement !== null ||
      !candidate.note.includes('改为「奇异」；选定位置前不能直接应用')) return null;
  const { places, placeCount } = candidate.quotation;
  if (placeCount !== 2 || places?.length !== 2 ||
      !places.every((place, index) => place.position === pinned.blockPosition && place.occurrence === index + 1)) return null;
  const first = text.indexOf(pinned.quote), second = text.indexOf(pinned.quote, first + 2);
  if (first < 0 || second < 0 || text.indexOf(pinned.quote, second + 2) !== -1) return null;
  const from = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text.slice(0, second))].length;
  if (from !== pinned.fromGrapheme || from + 2 !== pinned.toGrapheme) return null;
  return text.slice(0, second) + pinned.replacement + text.slice(second + 2);
}

// Verify the visible review card for the same finding and mark. A paragraph is
// context only. Repeated words can be shown, but neither card offers Apply.
export function annotationCard(item) {
  const context = item.quotation.level === 'context';
  if (!context && item.quotation.level !== 'candidates') return 'false';
  const state = context
    ? '原文核对：只能定位到这一段；审阅写出的文字与稿件不一致，没有列为原文。请看上下文或重新审阅这一段。'
    : `原文核对：待选位置：第 ${item.blockPosition} 段第 1、2 处；尚未确定是哪一处，请到稿件中选定后再改。`;
  return `(() => {
    const cards = [...document.querySelectorAll('article.review-finding')].filter(card => card.dataset.findingId === ${JSON.stringify(item.findingId)});
    const [card] = cards;
    if (cards.length !== 1 || card.dataset.markId !== ${JSON.stringify(item.markId)} || card.dataset.output !== 'annotation' ||
        card.querySelector('.review-finding-replacement, [data-review-action="accept-apply"]') ||
        ![...card.querySelectorAll('.review-finding-state')].some(line => line.textContent === ${JSON.stringify(state)})) return false;
    const note = card.querySelector('.review-finding-note')?.textContent;
    if (!note || note.includes('【引文未逐字匹配】') || note.includes('【锚点不唯一】')) return false;
    const quote = card.querySelector('.review-finding-quote');
    return ${context
      ? `!quote && [...card.querySelectorAll('.review-finding-basis')].some(line => line.textContent === ${JSON.stringify('所在段落（上下文，非引文）：' + item.quotation.context)})`
      : `quote?.textContent === '「古怪」' && note.includes('改为「奇异」；选定位置前不能直接应用')`};
  })()`;
}
