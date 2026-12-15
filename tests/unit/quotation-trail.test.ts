import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import { refuseOutwardDocx } from '../support/outward-docx.js';
import { EARLIER_TEXTS, PINNED_TEXTS, QUOTATION_CASES, founded, printQuotations } from '../support/quotation-chain.js';
import { KNOWN_QUOTATION_DEFECT, refuseQuotations, standingOccurrences } from '../support/quotation-trail.js';

// Fast half of the verbatim contract (Issue #1847). The product's own answer to the same question is
// `product-verdict.verdict.ts`. The faults judged here are put into a package authored in this file, so a correct product (#1862)
// never takes the known-bad input away.

const good = founded(QUOTATION_CASES);

/** The same file with its document part changed. */
function altered(bytes: Uint8Array, change: (xml: string) => string): Uint8Array {
  const parts = unzipSync(bytes), before = strFromU8(parts['word/document.xml']!), after = change(before);
  // An alteration that altered nothing would prove nothing.
  if (after === before) throw new Error('ALTERATION_MISSED');
  return zipSync({ ...parts, 'word/document.xml': strToU8(after) }, { mtime: fixedArchiveTime() });
}

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WITHHELD = '（未能逐字定位）', REPEATED = '待选位置：尚未确定是哪一处。';

/** A correct report written here and not by the product: one table per case, its original words or a withheld column. */
function authored(cases: typeof QUOTATION_CASES): Uint8Array {
  const row = (label: string, text: string): string => `<w:tr>${[label, text].map((cell) => `<w:tc><w:p><w:r><w:t xml:space="preserve">${cell}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`;
  const tables = cases.map(({ tag, quote, original, standing, repeated }) => `<w:tbl>${row('问题简述', `${tag}：请编辑核对。`)}` +
    `${row('问题所对应的原文', standing === 'verbatim' ? original ?? quote : WITHHELD)}${repeated === true ? row('原文核对', REPEATED) : ''}</w:tbl>`).join('');
  const part = (name: string, target: string): string => `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${RELATION}/${name}" Target="${target}"/></Relationships>`;
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${PACKAGE}/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': strToU8(part('officeDocument', 'word/document.xml')),
    'docProps/core.xml': strToU8(`<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties"/>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${WORD}"><w:body>${tables}<w:sectPr/></w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(part('styles', 'styles.xml')),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${WORD}"/>`),
  }, { mtime: fixedArchiveTime() });
}

describe('the verbatim column of a published report', () => {
  it('prints every founded quotation as the pinned revision holds it, and nothing a reader is not shown', () => {
    const docx = printQuotations(PINNED_TEXTS, good);
    expect(refuseQuotations(docx, PINNED_TEXTS, good)).toEqual([]);
    expect(refuseOutwardDocx(docx, { required: good.map(({ name, quote, original }) => ({ name, text: original ?? quote })),
      internal: [{ name: 'earlier-revision', text: EARLIER_TEXTS[0]! }] })).toEqual([]);
  });

  it('prints no model wording as 原文 for a rewritten or former-revision quotation', () => {
    const docx = printQuotations(PINNED_TEXTS, QUOTATION_CASES);
    expect(refuseQuotations(docx, PINNED_TEXTS, QUOTATION_CASES)).toEqual(KNOWN_QUOTATION_DEFECT);
  });

  it('accepts the same answers once the column stops claiming them, and refuses again when one claim returns', () => {
    const unfounded = QUOTATION_CASES.filter(({ name }) => ['rewritten', 'earlier-revision'].includes(name));
    const right = authored(QUOTATION_CASES);
    expect(refuseQuotations(right, PINNED_TEXTS, QUOTATION_CASES)).toEqual([]);
    // Each false claim goes into the row of its own tag, in place of the withheld words.
    const claim = (xml: string, { tag, quote }: typeof unfounded[number], form = quote): string => {
      const at = xml.indexOf(`>${WITHHELD}<`, xml.indexOf(tag));
      return `${xml.slice(0, at)}>${form}<${xml.slice(at + WITHHELD.length + 2)}`;
    };
    const claimed = altered(right, (xml) => unfounded.reduce((text, entry) => claim(text, entry), xml));
    expect(refuseQuotations(claimed, PINNED_TEXTS, QUOTATION_CASES)).toEqual(['UNFOUNDED_AS_ORIGINAL:earlier-revision', 'UNFOUNDED_AS_ORIGINAL:rewritten']);
    const withdrawn = altered(claimed, (xml) => unfounded.reduce((text, { quote }) => text.replace(`>${quote}<`, `>${WITHHELD}<`), xml));
    expect(refuseQuotations(withdrawn, PINNED_TEXTS, QUOTATION_CASES)).toEqual([]);
    expect(refuseQuotations(altered(withdrawn, (xml) => claim(xml, unfounded[0]!, `<![CDATA[${unfounded[0]!.quote}]]>`)), PINNED_TEXTS, QUOTATION_CASES))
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
    expect(refuseQuotations(altered(authored(good), (xml) => xml.replace(REPEATED, '已定位。')), PINNED_TEXTS, good)).toEqual(['REPEAT_UNDISCLOSED:repeated']);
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
