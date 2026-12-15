import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import { readDocx, refuseOutwardDocx, type OutwardDocxExpectation } from '../support/outward-docx.js';

// The independent DOCX check of Issue #1847 against packages authored here, every word of them a neutral marker. The product has no
// author-facing view yet: these packages prove the check itself, and say nothing about what AI7 can write.

const INTERNAL = '内部标记甲乙丙';
const NAMES = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WORD = `xmlns:w="${NAMES}"`;
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT = 'http://purl.oclc.org/ooxml';
const RELATIONSHIPS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const root = (target: string, type = 'officeDocument'): string => `<Relationships ${RELATIONSHIPS}><Relationship Id="r1" Type="${RELATION}/${type}" Target="${target}"/></Relationships>`;
const run = (text: string, properties = ''): string => `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string): string => `<w:p>${content}</w:p>`;
const VISIBLE = paragraph(run('对外措辞一句。')) + paragraph(run('原字“甲乙”。'));
const main = (content: string, names = WORD): Package => ({ parts: { 'word/document.xml': `<w:document ${names}>${content}</w:document>` } });
const lead = (target: string): Package => ({ parts: { '_rels/.rels': root(target) } });
const types = (from: string, to: string): Package => ({ parts: { '[Content_Types].xml': TYPES.replace(from, to) } });
const entry = (from: string, to: string): Package => ({ parts: { '_rels/.rels': root('word/document.xml').replace(from, to) } });
const UNREAD = ['REQUIRED_MISSING:outward-wording', 'REQUIRED_MISSING:source-text'];
const EXPECTED: OutwardDocxExpectation = {
  required: [{ name: 'outward-wording', text: '对外措辞一句。' }, { name: 'source-text', text: '原字“甲乙”。' }],
  internal: [{ name: 'analysis', text: INTERNAL }],
};

interface Package { body?: string; parts?: Readonly<Record<string, string | Uint8Array>>; relationships?: string; title?: string; omit?: string }

function author({ body = VISIBLE, parts = {}, relationships = '', title = '作者稿', omit }: Package = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(TYPES),
    '_rels/.rels': strToU8(root('word/document.xml')),
    'docProps/core.xml': strToU8(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></cp:coreProperties>`),
    'word/document.xml': strToU8(`<w:document ${WORD}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(`<Relationships ${RELATIONSHIPS}><Relationship Id="r1" Type="${RELATION}/styles" Target="styles.xml"/>${relationships}</Relationships>`),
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
    ['type table that does not name the document', { parts: { '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' } }, ['DOCUMENT_UNTYPED']],
    ['missing root relationships', { omit: '_rels/.rels' }, ['PART_MISSING:_rels/.rels']],
    ['root relationships that name no document', { parts: { '_rels/.rels': root('word/document.xml', 'extended-properties') } }, ['DOCUMENT_UNRELATED']],
    ['root relationship to another part', { parts: { '_rels/.rels': root('word/styles.xml') } }, ['DOCUMENT_UNRELATED']],
    // Words the main part holds without their being the document's body.
    ['body element, taken away', main(VISIBLE), ['BODY_EMPTY', 'BODY_MISSING', ...UNREAD]],
    ['body, left empty with the words before it', main(`${VISIBLE}<w:body/>`), ['BODY_EMPTY', ...UNREAD]],
    ['body, left empty with the words after it', main(`<w:body><w:sectPr/></w:body>${VISIBLE}`), ['BODY_EMPTY', ...UNREAD]],
    ['body, written twice', main(`<w:body>${VISIBLE}</w:body><w:body/>`), ['BODY_REPEATED']],
    ['vocabulary, which only shares its names with Word', main(`<w:body>${VISIBLE}</w:body>`, 'xmlns:w="urn:neutral"'), ['BODY_EMPTY', 'DOCUMENT_ELEMENT_MISSING', ...UNREAD]],
    ['body element, of another vocabulary', main(`<n:body xmlns:n="urn:neutral">${VISIBLE}</n:body>`), ['BODY_EMPTY', 'BODY_MISSING', ...UNREAD]],
    ['text elements, of another vocabulary', { body: VISIBLE.replaceAll('<w:t ', '<n:t xmlns:n="urn:neutral" ').replaceAll('</w:t>', '</n:t>') }, ['BODY_EMPTY', ...UNREAD]],
    ['source text, under an element of another vocabulary', { body: `${paragraph(run('对外措辞一句。'))}<n:p xmlns:n="urn:neutral">${paragraph(run('原字“甲乙”。'))}</n:p>` }, ['REQUIRED_MISSING:source-text']],
    ['source text, in no run', { body: `${paragraph(run('对外措辞一句。'))}${paragraph('<w:t>原字“甲乙”。</w:t>')}` }, ['REQUIRED_MISSING:source-text']],
    ['source text, as deleted text no revision marks', { body: paragraph(run('对外措辞一句。')) + paragraph('<w:r><w:delText>原字“甲乙”。</w:delText></w:r>') }, ['REQUIRED_MISSING:source-text']],
    // Root relationships that do not lead to the main part. None is ever looked up.
    ['root relationship, to the same path of a site', lead('https://example.org/word/document.xml'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_EXTERNAL:_rels/.rels']],
    ['root relationship, to the same path of a host', lead('//example.org/word/document.xml'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_EXTERNAL:_rels/.rels']],
    ['root relationship, to the same path of a disk', lead('file:///word/document.xml'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_EXTERNAL:_rels/.rels']],
    ['root relationship, with a malformed escape', lead('word/%ZZdocument.xml'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_DANGLING:_rels/.rels']],
    ['root relationship, with a malformed address', lead('https://[/word/document.xml'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_DANGLING:_rels/.rels']],
    ['root relationship, with an escaped separator', lead('word%2Fdocument.xml'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_DANGLING:_rels/.rels']],
    ['root relationship, with no target', lead(''), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_DANGLING:_rels/.rels']],
    ['document relationship, to a site without saying so', { relationships: `<Relationship Id="r2" Type="${RELATION}/hyperlink" Target="https://example.org/a"/>` }, ['RELATIONSHIP_EXTERNAL:word/_rels/document.xml.rels']],
    // A package table that only resembles the real one, or whose real value a namesake from another vocabulary covers.
    ['type table, of another vocabulary', types('http://schemas.openxmlformats.org/package/2006/content-types', 'urn:neutral'), ['DOCUMENT_UNTYPED']],
    ['document type, with only its ending kept', types('application/vnd.openxmlformats-officedocument.', 'application/neutral.'), ['DOCUMENT_UNTYPED']],
    ['document type, covered by a namesake', types('<Override PartName="/word/document.xml" ContentType=', '<Override xmlns:n="urn:neutral" PartName="/word/document.xml" ContentType="application/xml" n:ContentType='), ['DOCUMENT_UNTYPED']],
    ['root relationships, of another vocabulary', entry(RELATIONSHIPS, 'xmlns="urn:neutral"'), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_UNRECOGNIZED:_rels/.rels']],
    ['root relationship, one container too deep', { parts: { '_rels/.rels': root('word/document.xml').replace('<Relationship ', '<n><Relationship ').replace('/></Relationships>', '/></n></Relationships>') } },
      ['DOCUMENT_UNRELATED', 'RELATIONSHIP_UNRECOGNIZED:_rels/.rels']],
    ['root relationship, with only the ending of its type kept', entry(RELATION, 'urn:neutral'), ['DOCUMENT_UNRELATED']],
    ['root relationship, its missing target covered by a namesake', entry('Target=', 'xmlns:n="urn:neutral" Target="word/absent.xml" n:Target='), ['DOCUMENT_UNRELATED', 'RELATIONSHIP_DANGLING:_rels/.rels']],
    ['hidden run, its hiding covered by a namesake', { body: VISIBLE + paragraph(run(INTERNAL, '<w:rPr><w:vanish xmlns:n="urn:neutral" n:val="0"/></w:rPr>')) }, ['HIDDEN_TEXT', 'INTERNAL_TEXT:analysis:hidden']],
    ['malformed document part', { parts: { 'word/document.xml': '<w:document' } },
      ['BODY_EMPTY', 'PART_UNREADABLE:word/document.xml', 'REQUIRED_MISSING:outward-wording', 'REQUIRED_MISSING:source-text']],
  ])('refuses the same document broken in its %s, and passes it once put right', (_name, broken, refusals) => {
    const whole = author(), damaged = author(broken);
    expect(refuseOutwardDocx(damaged, EXPECTED)).toEqual(refusals);
    expect(refuseOutwardDocx(zipSync({ ...unzipSync(damaged), ...unzipSync(whole) }, { mtime: fixedArchiveTime() }), EXPECTED))
      // What the repair leaves behind is a part nobody named, which stays refused.
      .toEqual(refusals.filter((code) => code.startsWith('PART_UNEXPECTED') || code === 'COMMENTS' || /:(?:comment|header|footer|note|other)$/u.test(code)));
  });

  it.each([
    ['another prefix', `<文:document xmlns:文="${NAMES}"><文:body>${VISIBLE.replaceAll('w:', '文:')}</文:body></文:document>`],
    ['no prefix', `<document xmlns="${NAMES}"><body>${VISIBLE.replaceAll('w:', '')}</body></document>`],
    ['a prefix changed half way', `<w:document ${WORD}><v:body xmlns:v="${NAMES}">${VISIBLE}</v:body></w:document>`],
    ['the strict vocabulary', `<w:document xmlns:w="${STRICT}/wordprocessingml/main"><w:body>${VISIBLE}</w:body></w:document>`],
  ])('passes the same body written with %s, and still finds internal text in it', (_name, document) => {
    expect(refuseOutwardDocx(author({ parts: { 'word/document.xml': document } }), EXPECTED)).toEqual([]);
    expect(refuseOutwardDocx(author({ parts: { 'word/document.xml': document.replace('对外措辞一句。', `对外措辞一句。${INTERNAL}`) } }), EXPECTED))
      .toEqual(['INTERNAL_TEXT:analysis:visible']);
  });

  it('still finds internal text among the main part\'s words that are not its body\'s', () => {
    const outside = (words: string): Uint8Array => author(main(`<w:body>${VISIBLE}</w:body>${paragraph(run(words))}`));
    const foreign = (words: string): Uint8Array => author({ body: VISIBLE + paragraph(`<w:r><n:t xmlns:n="urn:neutral">${words}</n:t></w:r>`) });
    for (const written of [outside, foreign]) {
      expect(refuseOutwardDocx(written(INTERNAL), EXPECTED)).toEqual(['INTERNAL_TEXT:analysis:other']);
      expect(refuseOutwardDocx(written('中性字'), EXPECTED)).toEqual([]);
    }
  });

  it('passes a root relationship written from the package root, and names an untrusted structure to a plain reader too', () => {
    expect(refuseOutwardDocx(author(lead('/word/document.xml')), EXPECTED)).toEqual([]);
    // The strict form's own relationship, and a package table written with a prefix.
    expect(refuseOutwardDocx(author(entry(RELATION, `${STRICT}/officeDocument/relationships`)), EXPECTED)).toEqual([]);
    expect(refuseOutwardDocx(author({ parts: { '_rels/.rels': root('word/document.xml').replace('xmlns=', 'xmlns:p=').replaceAll('<Rel', '<p:Rel').replace('</Rel', '</p:Rel') } }), EXPECTED)).toEqual([]);
    expect(readDocx(author()).problems).toEqual([]);
    expect(readDocx(author(main(VISIBLE))).problems).toEqual(['BODY_MISSING']);
    expect(readDocx(author(lead('https://example.org/word/document.xml'))).problems).toEqual(['DOCUMENT_UNRELATED']);
    expect(readDocx(author(lead('word/%ZZdocument.xml'))).problems).toEqual(['DOCUMENT_UNRELATED']);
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
    const asked: OutwardDocxExpectation = { ...EXPECTED, required: [...EXPECTED.required, { name: 'comment', text: '请核对。', channel: 'comment' }, { name: 'suggestion', text: '改字', channel: 'inserted' }],
      parts: ['word/comments.xml'], allow: { comments: true, revisions: true } };
    expect(refuseOutwardDocx(comments('请核对。'), asked)).toEqual([]);
    expect(refuseOutwardDocx(comments(`请核对。${INTERNAL}`), asked)).toEqual(['INTERNAL_TEXT:analysis:comment']);
    // A suggestion outside the body is no more the document's than any other words there.
    const strayed = author({ parts: { ...main(`<w:body>${VISIBLE}</w:body>${paragraph(`<w:ins w:id="2" w:author="编辑">${run('改字')}</w:ins>`)}`).parts,
      'word/comments.xml': `<w:comments ${WORD}><w:comment w:id="1">${paragraph(run('请核对。'))}</w:comment></w:comments>` } });
    expect(refuseOutwardDocx(strayed, asked)).toEqual(['REQUIRED_MISSING:suggestion']);
  });

  it('takes each required text only from the place asked for, so no reviewer mark stands in for the document\'s own words', () => {
    const SOURCE = '原字“甲乙”。', COMMENT = '请核对。', SUGGESTION = '改字一处。';
    const carrying = (body: string, comment: string, inserted: string): Uint8Array => author({
      body: paragraph(run(body)) + paragraph(`<w:ins w:id="2" w:author="编辑">${run(inserted)}</w:ins>`),
      parts: { 'word/comments.xml': `<w:comments ${WORD}><w:comment w:id="1">${paragraph(run(comment))}</w:comment></w:comments>` } });
    // Named neutrally: only the place decides, never what a text is called.
    const source = { name: 'a', text: SOURCE }, comment = { name: 'b', text: COMMENT, channel: 'comment' }, suggestion = { name: 'c', text: SUGGESTION, channel: 'inserted' } as const;
    const asked = { required: [source, comment, suggestion], internal: EXPECTED.internal, parts: ['word/comments.xml'], allow: { comments: true, revisions: true } } as OutwardDocxExpectation;
    const whole = carrying(SOURCE, COMMENT, SUGGESTION);
    for (const [moved, refusals] of [
      [carrying('无关文字。', SOURCE + COMMENT, SUGGESTION), ['REQUIRED_MISSING:a']],
      [carrying('无关文字。', COMMENT, SOURCE + SUGGESTION), ['REQUIRED_MISSING:a']],
      [carrying(COMMENT, SOURCE, SUGGESTION), ['REQUIRED_MISSING:a', 'REQUIRED_MISSING:b']],
      [carrying(SOURCE + SUGGESTION, COMMENT, '无关文字。'), ['REQUIRED_MISSING:c']],
    ] as const) {
      expect(refuseOutwardDocx(moved, asked)).toEqual(refusals);
      expect(refuseOutwardDocx(zipSync({ ...unzipSync(moved), ...unzipSync(whole) }, { mtime: fixedArchiveTime() }), asked)).toEqual([]);
    }
    // A text with no place given is the document's own.
    expect(refuseOutwardDocx(whole, { ...asked, required: [source, { name: 'b', text: COMMENT }] })).toEqual(['REQUIRED_MISSING:b']);
  });

  it('reads tables cell by cell, with line breaks and nested tables kept apart', () => {
    const cell = (content: string): string => `<w:tc>${content}</w:tc>`;
    const inner = `<w:tbl><w:tr>${cell(paragraph(run('内')))}</w:tr></w:tbl>`;
    const body = `<w:tbl><w:tr>${cell(paragraph(run('一')) + paragraph(run('二')))}${cell(`${inner}${paragraph(`${run('三')}<w:r><w:br/></w:r>${run('四')}`)}`)}</w:tr></w:tbl>`;
    expect(readDocx(author({ body })).tables).toEqual([[['内']], [['一\n二', '三\n四']]]);
    expect(Object.keys(unzipSync(author({ body })))).toHaveLength(6);
  });
});
