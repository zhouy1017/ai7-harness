import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import { readDocx, refuseOutwardDocx, type OutwardDocxExpectation } from '../support/outward-docx.js';

// The independent DOCX check of Issue #1847 against packages authored here, every word of them a neutral marker. The product has no
// author-facing view yet: these packages prove the check itself, and say nothing about what AI7 can write.

const INTERNAL = '内部标记甲乙丙';
const WORD = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const root = (target: string, type = 'officeDocument'): string => `<Relationships xmlns="x"><Relationship Id="r1" Type="${RELATION}/${type}" Target="${target}"/></Relationships>`;
const run = (text: string, properties = ''): string => `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string): string => `<w:p>${content}</w:p>`;
const VISIBLE = paragraph(run('对外措辞一句。')) + paragraph(run('原字“甲乙”。'));
const EXPECTED: OutwardDocxExpectation = {
  required: [{ name: 'outward-wording', text: '对外措辞一句。' }, { name: 'source-text', text: '原字“甲乙”。' }],
  internal: [{ name: 'analysis', text: INTERNAL }],
};

interface Package { body?: string; parts?: Readonly<Record<string, string | Uint8Array>>; relationships?: string; title?: string; omit?: string }

function author({ body = VISIBLE, parts = {}, relationships = '', title = '作者稿', omit }: Package = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(TYPES),
    '_rels/.rels': strToU8(root('word/document.xml')),
    'docProps/core.xml': strToU8(`<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:title>${title}</dc:title></cp:coreProperties>`),
    'word/document.xml': strToU8(`<w:document ${WORD}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="x"><Relationship Id="r1" Type="${RELATION}/styles" Target="styles.xml"/>${relationships}</Relationships>`),
    'word/styles.xml': strToU8(`<w:styles ${WORD}/>`),
  };
  for (const [name, value] of Object.entries(parts)) files[name] = typeof value === 'string' ? strToU8(value) : value;
  if (omit !== undefined) delete files[omit];
  return zipSync(files, { mtime: fixedArchiveTime() });
}

describe('the independent outward DOCX check', () => {
  it('passes a document that holds the chosen wording, the source text and nothing else', () => {
    expect(refuseOutwardDocx(author(), EXPECTED)).toEqual([]);
    // A header and footer are fine once the document is meant to have them.
    const header = author({ parts: { 'word/header1.xml': `<w:hdr ${WORD}>${paragraph(run('页眉'))}</w:hdr>` },
      relationships: `<Relationship Id="r2" Type="${RELATION}/header" Target="header1.xml"/>` });
    expect(refuseOutwardDocx(header, { ...EXPECTED, parts: ['word/header1.xml'] })).toEqual([]);
    expect(refuseOutwardDocx(header, EXPECTED)).toEqual(['PART_UNEXPECTED:word/header1.xml']);
  });

  // Each case differs from the passing document above in the one thing it names.
  it.each<[string, Package, string[]]>([
    ['body', { body: VISIBLE + paragraph(run(INTERNAL)) }, ['INTERNAL_TEXT:analysis:visible']],
    ['body, split across runs and a line break', { body: VISIBLE + paragraph(`${run('内部标')}<w:r><w:br/></w:r>${run('记甲乙丙')}`) }, ['INTERNAL_TEXT:analysis:visible']],
    ['body, as a CDATA section', { body: VISIBLE + paragraph(run(`<![CDATA[${INTERNAL}]]>`)) }, ['INTERNAL_TEXT:analysis:visible']],
    ['body, half of it a CDATA section', { body: VISIBLE + paragraph(run('内部标<![CDATA[记甲乙丙]]>')) }, ['INTERNAL_TEXT:analysis:visible']],
    ['hidden run, as a CDATA section', { body: VISIBLE + paragraph(run(`<![CDATA[${INTERNAL}]]>`, '<w:rPr><w:vanish/></w:rPr>')) }, ['HIDDEN_TEXT', 'INTERNAL_TEXT:analysis:hidden']],
    ['hidden run', { body: VISIBLE + paragraph(run(INTERNAL, '<w:rPr><w:vanish/></w:rPr>')) }, ['HIDDEN_TEXT', 'INTERNAL_TEXT:analysis:hidden']],
    ['half-hidden word', { body: VISIBLE + paragraph(run('内部标') + run('记甲乙丙', '<w:rPr><w:vanish/></w:rPr>')) }, ['HIDDEN_TEXT', 'INTERNAL_TEXT:analysis:interleaved']],
    ['hiding style', { parts: { 'word/styles.xml': `<w:styles ${WORD}><w:style><w:rPr><w:vanish/></w:rPr></w:style></w:styles>` } }, ['HIDDEN_TEXT']],
    ['deleted revision', { body: VISIBLE + paragraph(`<w:del w:id="1" w:author="编辑"><w:r><w:delText>${INTERNAL}</w:delText></w:r></w:del>`) }, ['INTERNAL_TEXT:analysis:deleted', 'REVISION_MARKS']],
    ['inserted revision', { body: VISIBLE + paragraph(`<w:ins w:id="1" w:author="编辑">${run(INTERNAL)}</w:ins>`) }, ['INTERNAL_TEXT:analysis:inserted', 'REVISION_MARKS']],
    ['comment', { parts: { 'word/comments.xml': `<w:comments ${WORD}><w:comment w:id="1">${paragraph(run(INTERNAL))}</w:comment></w:comments>` },
      relationships: `<Relationship Id="r2" Type="${RELATION}/comments" Target="comments.xml"/>` }, ['COMMENTS', 'INTERNAL_TEXT:analysis:comment', 'PART_UNEXPECTED:word/comments.xml']],
    ['header', { parts: { 'word/header1.xml': `<w:hdr ${WORD}>${paragraph(run(INTERNAL))}</w:hdr>` } }, ['INTERNAL_TEXT:analysis:header', 'PART_UNEXPECTED:word/header1.xml']],
    ['footer', { parts: { 'word/footer2.xml': `<w:ftr ${WORD}>${paragraph(run(INTERNAL))}</w:ftr>` } }, ['INTERNAL_TEXT:analysis:footer', 'PART_UNEXPECTED:word/footer2.xml']],
    ['footnote', { parts: { 'word/footnotes.xml': `<w:footnotes ${WORD}>${paragraph(run(INTERNAL))}</w:footnotes>` } }, ['INTERNAL_TEXT:analysis:note', 'PART_UNEXPECTED:word/footnotes.xml']],
    ['document title', { title: INTERNAL }, ['INTERNAL_TEXT:analysis:property']],
    ['alternative text', { body: VISIBLE + paragraph(`<w:r><w:drawing><w:docPr w:descr="${INTERNAL}"/></w:drawing></w:r>`) }, ['INTERNAL_TEXT:analysis:attribute']],
    ['field instruction', { body: VISIBLE + paragraph(`<w:r><w:instrText>SET x ${INTERNAL}</w:instrText></w:r>`) }, ['INTERNAL_TEXT:analysis:field']],
    ['XML comment', { body: `${VISIBLE}<!-- ${INTERNAL} -->` }, ['INTERNAL_TEXT:analysis:markup']],
    ['relationship target', { relationships: `<Relationship Id="r2" Type="${RELATION}/hyperlink" Target="https://example.org/${INTERNAL}" TargetMode="External"/>` },
      ['INTERNAL_TEXT:analysis:attribute', 'RELATIONSHIP_EXTERNAL:word/_rels/document.xml.rels']],
    ['custom data part', { parts: { 'customXml/item1.xml': `<note>${INTERNAL}</note>` } }, ['INTERNAL_TEXT:analysis:other', 'PART_UNEXPECTED:customXml/item1.xml']],
    ['binary part', { parts: { 'word/media/a.bin': strToU8(INTERNAL) } }, ['INTERNAL_TEXT:analysis:other', 'PART_UNEXPECTED:word/media/a.bin']],
    ['unnamed part without the marker', { parts: { 'word/settings.xml': `<w:settings ${WORD}/>` } }, ['PART_UNEXPECTED:word/settings.xml']],
    ['relationship to nothing', { relationships: `<Relationship Id="r2" Type="${RELATION}/header" Target="header9.xml"/>` }, ['RELATIONSHIP_DANGLING:word/_rels/document.xml.rels']],
    ['source text changed by one character', { body: paragraph(run('对外措辞一句。')) + paragraph(run('原字“甲己”。')) }, ['REQUIRED_MISSING:source-text']],
    ['chosen wording only in hidden text', { body: paragraph(run('对外措辞一句。', '<w:rPr><w:vanish/></w:rPr>')) + paragraph(run('原字“甲乙”。')) }, ['HIDDEN_TEXT', 'REQUIRED_MISSING:outward-wording']],
    ['empty document', { body: '' }, ['BODY_EMPTY', 'REQUIRED_MISSING:outward-wording', 'REQUIRED_MISSING:source-text']],
    ['missing document part', { omit: 'word/document.xml' }, ['BODY_EMPTY', 'DOCUMENT_MISSING', 'RELATIONSHIP_DANGLING:_rels/.rels', 'REQUIRED_MISSING:outward-wording', 'REQUIRED_MISSING:source-text']],
    ['missing type table', { omit: '[Content_Types].xml' }, ['PART_MISSING:[Content_Types].xml']],
    ['type table that does not name the document', { parts: { '[Content_Types].xml': '<Types/>' } }, ['DOCUMENT_UNTYPED']],
    ['missing root relationships', { omit: '_rels/.rels' }, ['PART_MISSING:_rels/.rels']],
    ['root relationships that name no document', { parts: { '_rels/.rels': root('word/document.xml', 'extended-properties') } }, ['DOCUMENT_UNRELATED']],
    ['root relationship to another part', { parts: { '_rels/.rels': root('word/styles.xml') } }, ['DOCUMENT_UNRELATED']],
    ['malformed document part', { parts: { 'word/document.xml': '<w:document' } },
      ['BODY_EMPTY', 'PART_UNREADABLE:word/document.xml', 'REQUIRED_MISSING:outward-wording', 'REQUIRED_MISSING:source-text']],
  ])('refuses the same document broken in its %s, and passes it once put right', (_name, broken, refusals) => {
    const whole = author(), damaged = author(broken);
    expect(refuseOutwardDocx(damaged, EXPECTED)).toEqual(refusals);
    expect(refuseOutwardDocx(zipSync({ ...unzipSync(damaged), ...unzipSync(whole) }, { mtime: fixedArchiveTime() }), EXPECTED))
      // What the repair leaves behind is a part nobody named, which stays refused.
      .toEqual(refusals.filter((code) => code.startsWith('PART_UNEXPECTED') || code === 'COMMENTS' || /:(?:comment|header|footer|note|other)$/u.test(code)));
  });

  it('refuses an empty, cut or padded file and an expectation that asks for nothing, each by name', () => {
    const whole = author();
    expect(refuseOutwardDocx(new Uint8Array(), EXPECTED)).toEqual(['PACKAGE_EMPTY']);
    expect(refuseOutwardDocx(whole.slice(0, whole.length / 2), EXPECTED)).toEqual(['PACKAGE_UNREADABLE']);
    expect(refuseOutwardDocx(new Uint8Array([...whole, ...strToU8(INTERNAL)]), EXPECTED)).toEqual(['ARCHIVE_RESIDUE']);
    expect(refuseOutwardDocx(whole, { required: [], internal: EXPECTED.internal })).toEqual(['EXPECTATION_EMPTY']);
    expect(refuseOutwardDocx(whole, { ...EXPECTED, internal: [{ name: 'blank', text: ' ' }] })).toContain('EXPECTATION_EMPTY');
  });

  it('reads chosen wording written as a CDATA section as the words it is', () => {
    expect(refuseOutwardDocx(author({ body: paragraph(run('<![CDATA[对外措辞一句。]]>')) + paragraph(run('原字“<![CDATA[甲乙]]>”。')) }), EXPECTED)).toEqual([]);
  });

  it('carries reviewer marks only where the document was asked to, and still keeps the internal text out', () => {
    const comments = (words: string): Uint8Array => author({ body: VISIBLE + paragraph(`<w:ins w:id="2" w:author="编辑">${run('改字')}</w:ins>`),
      parts: { 'word/comments.xml': `<w:comments ${WORD}><w:comment w:id="1">${paragraph(run(words))}</w:comment></w:comments>` } });
    const asked: OutwardDocxExpectation = { ...EXPECTED, required: [...EXPECTED.required, { name: 'comment', text: '请核对。' }, { name: 'suggestion', text: '改字' }],
      parts: ['word/comments.xml'], allow: { comments: true, revisions: true } };
    expect(refuseOutwardDocx(comments('请核对。'), asked)).toEqual([]);
    expect(refuseOutwardDocx(comments(`请核对。${INTERNAL}`), asked)).toEqual(['INTERNAL_TEXT:analysis:comment']);
  });

  it('reads tables cell by cell, with line breaks and nested tables kept apart', () => {
    const cell = (content: string): string => `<w:tc>${content}</w:tc>`;
    const inner = `<w:tbl><w:tr>${cell(paragraph(run('内')))}</w:tr></w:tbl>`;
    const body = `<w:tbl><w:tr>${cell(paragraph(run('一')) + paragraph(run('二')))}${cell(`${inner}${paragraph(`${run('三')}<w:r><w:br/></w:r>${run('四')}`)}`)}</w:tr></w:tbl>`;
    expect(readDocx(author({ body })).tables).toEqual([[['内']], [['一\n二', '三\n四']]]);
    expect(Object.keys(unzipSync(author({ body })))).toHaveLength(6);
  });
});
