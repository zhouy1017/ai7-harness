import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import { refuseOutwardDocx } from '../support/outward-docx.js';
import { EARLIER_TEXTS, PINNED_TEXTS, QUOTATION_CASES, founded, printQuotations } from '../support/quotation-chain.js';
import { KNOWN_QUOTATION_DEFECT, refuseQuotations, standingOccurrences } from '../support/quotation-trail.js';

// Fast half of the verbatim contract (Issue #1847). The product's own answer to the same question is
// `product-verdict.verdict.ts`, which fails for as long as the defect named below stands.

const good = founded(QUOTATION_CASES);

/** The same file with its document part changed. */
function altered(bytes: Uint8Array, change: (xml: string) => string): Uint8Array {
  const parts = unzipSync(bytes), before = strFromU8(parts['word/document.xml']!), after = change(before);
  // An alteration that altered nothing would prove nothing.
  if (after === before) throw new Error('ALTERATION_MISSED');
  return zipSync({ ...parts, 'word/document.xml': strToU8(after) }, { mtime: fixedArchiveTime() });
}

describe('the verbatim column of a published report', () => {
  it('prints every founded quotation as the pinned revision holds it, and nothing a reader is not shown', () => {
    const docx = printQuotations(PINNED_TEXTS, good);
    expect(refuseQuotations(docx, PINNED_TEXTS, good)).toEqual([]);
    expect(refuseOutwardDocx(docx, { required: good.map(({ name, quote, original }) => ({ name, text: original ?? quote })),
      internal: [{ name: 'earlier-revision', text: EARLIER_TEXTS[0]! }] })).toEqual([]);
  });

  it('catches this baseline printing model wording as 原文, for exactly the two known cases', () => {
    const docx = printQuotations(PINNED_TEXTS, QUOTATION_CASES);
    expect(refuseQuotations(docx, PINNED_TEXTS, QUOTATION_CASES)).toEqual(KNOWN_QUOTATION_DEFECT);
  });

  it('accepts the same answers once the column stops claiming them, and refuses again when one claim returns', () => {
    // A stand-in for a repaired file: the baseline's own output with the two false claims withdrawn.
    const withdraw = (xml: string, quote: string): string => xml.replace(`>${quote}<`, '>（未能逐字定位）<');
    const unfounded = QUOTATION_CASES.filter(({ name }) => ['rewritten', 'earlier-revision'].includes(name));
    const docx = printQuotations(PINNED_TEXTS, QUOTATION_CASES);
    const withdrawn = altered(docx, (xml) => unfounded.reduce((text, { quote }) => withdraw(text, quote), xml));
    expect(refuseQuotations(withdrawn, PINNED_TEXTS, QUOTATION_CASES)).toEqual([]);
    expect(refuseQuotations(altered(withdrawn, (xml) => xml.replace('>（未能逐字定位）<', `><![CDATA[${unfounded[0]!.quote}]]><`)), PINNED_TEXTS, QUOTATION_CASES))
      .toEqual(['UNFOUNDED_AS_ORIGINAL:rewritten']);
  });

  it('refuses the product’s own file without its type table or root relationships, and passes it with them back', () => {
    const docx = printQuotations(PINNED_TEXTS, good), parts = unzipSync(docx);
    for (const name of ['[Content_Types].xml', '_rels/.rels']) {
      const { [name]: taken, ...rest } = parts;
      expect(refuseQuotations(zipSync(rest, { mtime: fixedArchiveTime() }), PINNED_TEXTS, good)).toEqual([`PART_MISSING:${name}`]);
      expect(refuseQuotations(zipSync({ ...rest, [name]: taken! }, { mtime: fixedArchiveTime() }), PINNED_TEXTS, good)).toEqual([]);
    }
  });

  it('names each break of a correct file by its own reason', () => {
    const docx = printQuotations(PINNED_TEXTS, good);
    const judged = (change: (xml: string) => string): string[] => refuseQuotations(altered(docx, change), PINNED_TEXTS, good);
    expect(judged((xml) => xml.replaceAll('>合成原句甲只此一处<', '>合成原句乙只此一处<'))).toEqual(['ORIGINAL_DIFFERS:unique']);
    expect(judged((xml) => xml.replaceAll('意见甲', '意见'))).toEqual(['ROW_MISSING:unique', 'ROW_UNEXPECTED']);
    expect(judged((xml) => xml.replaceAll('锚点不唯一', '锚点'))).toEqual(['REPEAT_UNDISCLOSED:repeated']);
    expect(judged((xml) => xml.replace(/(<w:tbl>(?:(?!<w:tbl>).)*意见甲.*?<\/w:tbl>)/su, '$1$1'))).toEqual(['ROW_REPEATED:unique']);
    expect(judged((xml) => xml.replace(/<w:tbl>.*<\/w:tbl>/su, ''))).toEqual(['FINDINGS_MISSING', ...good.map(({ name }) => `ROW_MISSING:${name}`).sort()]);
    expect(refuseQuotations(new Uint8Array(), PINNED_TEXTS, good)).toEqual(['PACKAGE_EMPTY']);
  });

  it('refuses an empty question and a source that is not the pinned revision before it judges any output', () => {
    const docx = printQuotations(PINNED_TEXTS, good);
    expect(refuseQuotations(docx, PINNED_TEXTS, [])).toEqual(['CASES_EMPTY']);
    expect(refuseQuotations(docx, [], good)).toContain('SOURCE_EMPTY');
    expect(refuseQuotations(docx, EARLIER_TEXTS, QUOTATION_CASES)).toEqual(['SOURCE_MISMATCH:earlier-revision', 'SOURCE_MISMATCH:unique']);
  });

  it('counts whole characters only', () => {
    expect(standingOccurrences(['café cafe'], 'cafe')).toBe(1);
    expect(standingOccurrences(['👨‍👩‍👦'], '👨')).toBe(0);
    expect(standingOccurrences(PINNED_TEXTS, '合成重句一遍')).toBe(2);
    expect(standingOccurrences(PINNED_TEXTS, '')).toBe(0);
  });
});
