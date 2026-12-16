/**
 * The technical text no local predicate reads: fenced code, inline code, addresses and mail addresses. Shared by the registered
 * checker and the built-in K02 rules (#1882), so both leave the same places alone. One instance reads the paragraphs of one
 * scope in order, because a fence stays open across paragraphs. Ranges are UTF-16 offsets; the reader widens them to graphemes.
 */
export function createTextExclusions(): (text: string) => ReadonlyArray<{ readonly from: number; readonly to: number }> {
  let fence: { char: string; length: number } | null = null;
  return (text) => {
    const whole = [{ from: 0, to: text.length }];
    const fenceMark = /^(\s*)(`{3,}|~{3,})/u.exec(text);
    if (fence !== null) {
      if (fenceMark?.[2]?.[0] === fence.char && fenceMark[2].length >= fence.length && text.slice(fenceMark[0].length).trim() === '') fence = null;
      return whole;
    }
    if (fenceMark !== null) {
      fence = { char: fenceMark[2]![0]!, length: fenceMark[2]!.length };
      return whole;
    }
    const ranges: { from: number; to: number }[] = [];
    let offset = 0;
    while (offset < text.length) {
      const start = text.indexOf('`', offset);
      if (start < 0) break;
      let endStart = start;
      while (text[endStart] === '`') endStart++;
      const delimiter = text.slice(start, endStart);
      let end = text.indexOf(delimiter, endStart);
      while (end >= 0 && (text[end - 1] === '`' || text[end + delimiter.length] === '`')) end = text.indexOf(delimiter, end + 1);
      offset = end < 0 ? text.length : end + delimiter.length;
      ranges.push({ from: start, to: offset });
    }
    for (const token of text.matchAll(/\S+/gu)) {
      if (/^(?:https?:\/\/|www\.)/iu.test(token[0]) || /^[\x21-\x7e]+@[^@\s]+\.[^@\s]+$/u.test(token[0])) ranges.push({ from: token.index, to: token.index + token[0].length });
    }
    return ranges;
  };
}
