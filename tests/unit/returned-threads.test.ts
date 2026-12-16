import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authorDocx, verifyAuthorOutline } from '../../src/service/author-outline.js';
import { replyOutlineDocx, verifyReplyOutline, type ReplyOutlinePlan } from '../../src/service/returned/threads-docx.js';
import { readReplies, readReturnedDocx } from '../../src/service/returned/threads-reader.js';
import type { SentThread } from '../../src/shared/protocol/returned-threads.js';
import { answered, edited, packed, partsOf, renumbered, type AuthorReply } from '../support/returned-threads.js';

const DOCUMENT = 'word/document.xml';
const COMMENTS = 'word/comments.xml';
const EXTENDED = 'word/commentsExtended.xml';
const paragraphs = ['作者讨论提纲', '讨论点：色彩', '想请教的问题：这里保留原色吗？', '讨论点：开头 & <留白>', '想请教的问题：花园是否留白？'];
const plan: ReplyOutlinePlan = { paragraphs, fileMark: 'f'.repeat(32), threads: [{ threadId: 'a'.repeat(32), from: 1, to: 3 }, { threadId: 'b'.repeat(32), from: 3, to: 5 }] };
const threads: SentThread[] = plan.threads.map(({ threadId, from, to }) => ({
  threadId, pointId: threadId, words: paragraphs.slice(from, to), before: paragraphs[from - 1]!, after: paragraphs[to] ?? null, members: [],
}));
const exportId = randomUUID();
const sent = replyOutlineDocx(plan);
const read = (bytes: Uint8Array) => readReplies(readReturnedDocx(bytes), exportId, threads);
const only = (bytes: Uint8Array) => { const { replies } = read(bytes); expect(replies).toHaveLength(1); return replies[0]!; };
const one: AuthorReply = { at: 0, body: '可以保留。' };

describe('the file the author can answer', () => {
  it('adds only fixed comments and random marks to the exact ordinary outline', () => {
    const parts = partsOf(sent);
    const ordinary = partsOf(authorDocx(paragraphs));
    expect(Object.keys(parts).sort()).toEqual([...Object.keys(ordinary), COMMENTS, EXTENDED].sort());
    // Taking the marks away by name leaves the ordinary outline, byte for byte.
    const bare = parts[DOCUMENT]!.replace(/<w:r><w:commentReference w:id="\d+"\/><\/w:r>|<w:(?:bookmark|commentRange)(?:Start|End) [^>]*\/>/gu, '');
    expect(bare).toBe(ordinary[DOCUMENT]);
    for (const part of ['docProps/core.xml', 'word/styles.xml', '_rels/.rels']) expect(parts[part]).toBe(ordinary[part]);
    expect([...parts[DOCUMENT]!.matchAll(/w:name="([^"]*)"/gu)].map((match) => match[1])).toEqual(['_f' + plan.fileMark, '_r' + 'a'.repeat(32), '_r' + 'b'.repeat(32)]);
    expect(parts[COMMENTS]!.match(/<w:t [^>]*>([^<]*)/gu)).toEqual(Array(2).fill('<w:t xml:space="preserve">请在这条批注下回复。'));
    expect(read(sent)).toEqual({ replies: [], missingThreadIds: [] });
  });

  it('is refused by the ordinary outline check, and refuses the ordinary file itself', () => {
    expect(() => verifyAuthorOutline(sent, paragraphs)).toThrow(expect.objectContaining({ code: 'DELIVERY_DOCX_INVALID' }));
    expect(() => verifyReplyOutline(authorDocx(paragraphs), plan)).toThrow(expect.objectContaining({ code: 'DELIVERY_DOCX_INVALID' }));
  });

  it.each([
    ['正文', DOCUMENT, (xml: string) => xml.replace('</w:body>', '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>风险暗记</w:t></w:r></w:p></w:body>')],
    ['批注', COMMENTS, (xml: string) => xml.replace('请在这条批注下回复。', '请在这条批注下回复。内部分析')],
    ['批注作者', COMMENTS, (xml: string) => xml.replace('w:author="编辑"', 'w:author="模型"')],
    ['线程扩展', EXTENDED, (xml: string) => xml.replace('w15:done="0"', 'w15:done="0" w15:run="内部标识"')],
    ['属性', 'docProps/core.xml', (xml: string) => xml.replace('</dc:title>', '</dc:title><dc:creator>内部</dc:creator>')],
    ['关系', 'word/_rels/document.xml.rels', (xml: string) => xml.replace('</Relationships>', '<Relationship Id="rId9" Type="x" Target="C:/内部" TargetMode="External"/></Relationships>')],
    ['类型', '[Content_Types].xml', (xml: string) => xml.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>')],
    ['样式', 'word/styles.xml', (xml: string) => xml.replace('</w:styles>', '<!--内部--></w:styles>')],
  ])('refuses internal material planted in %s', (_, part, change) => {
    expect(() => verifyReplyOutline(edited(sent, part, change), plan)).toThrow(expect.objectContaining({ code: 'DELIVERY_DOCX_INVALID' }));
  });

  it('refuses an added part, a plan that misses a paragraph and a mark that says something', () => {
    expect(() => verifyReplyOutline(packed({ ...partsOf(sent), 'word/media/a.txt': '内部' }), plan)).toThrow(expect.objectContaining({ code: 'DELIVERY_DOCX_INVALID' }));
    for (const bad of [{ ...plan, threads: plan.threads.slice(1) }, { ...plan, threads: [] }, { ...plan, fileMark: 'run-internal' }, { ...plan, fileMark: 'a'.repeat(32) }]) {
      expect(() => replyOutlineDocx(bad)).toThrow(expect.objectContaining({ code: 'REPLY_OUTLINE_INVALID' }));
    }
  });
});

describe('replies read back', () => {
  it('keeps every level, author and word of a conversation apart from what was sent', () => {
    const { replies } = read(answered(sent, [one, { at: 0, body: '那第三章呢？', author: '周编', parent: 0 }, { at: 0, body: '也保留。', parent: 1 }, { at: 1, body: '留白。' }]));
    expect(replies.map(({ body, authorLabel, problems }) => [body, authorLabel, problems])).toEqual([
      ['可以保留。', '沈舟', []], ['那第三章呢？', '周编', []], ['也保留。', '沈舟', []], ['留白。', '沈舟', []]]);
    expect(replies.map(({ parentId }) => parentId)).toEqual([null, replies[0]!.replyId, replies[1]!.replyId, null]);
    expect(replies.map(({ threadId }) => threadId?.[0])).toEqual(['a', 'a', 'a', 'b']);
  });

  it('keeps each identity through renumbering and reordering, also between equal replies', () => {
    const file = answered(sent, [one, { at: 0, body: '同意' }, { at: 0, body: '同意', parent: 0 }, { at: 1, body: '同意' }, { at: 1, body: '同意' }]);
    const relation = (bytes: Uint8Array) => read(bytes).replies.map(({ replyId, parentId, threadId, body, problems }) => JSON.stringify([replyId, parentId, threadId, body, problems])).sort();
    const first = relation(file);
    expect(new Set(first).size).toBe(5);
    expect(relation(renumbered(file))).toEqual(first);
    expect(relation(renumbered(renumbered(file)))).toEqual(first);
  });

  const reply = answered(sent, [one]);
  const swapped = (xml: string) => xml.replace('讨论点：色彩', '讨论点：声音');
  const wholeParagraphs = (xml: string) => /(<w:p><w:bookmarkStart w:id="1".*?)(?=<w:p><w:bookmarkStart w:id="2")/su.exec(xml)![1]!;
  it.each<[string, Uint8Array, string[]]>([
    ['the same words moved under another question', edited(reply, DOCUMENT, (xml) => { const moved = wholeParagraphs(xml); return xml.replace(moved, '').replace('<w:sectPr>', () => moved + '<w:sectPr>'); }), ['context-changed']],
    ['words that were changed', edited(reply, DOCUMENT, swapped), ['words-changed']],
    ['a changed neighbour', edited(reply, DOCUMENT, (xml) => xml.replace('讨论点：开头', '讨论点：结尾')), ['context-changed']],
    ['the last question moved to the front', edited(answered(sent, [{ ...one, at: 1 }]), DOCUMENT, (xml) => { const moved = /(<w:p><w:bookmarkStart w:id="2".*?)(?=<w:sectPr>)/su.exec(xml)![1]!; return xml.replace(moved, '').replace('<w:p><w:bookmarkStart w:id="1"', (found) => moved + found); }), ['context-changed']],
    ['a copied exchange', edited(reply, DOCUMENT, (xml) => xml.replace('<w:sectPr>', () => wholeParagraphs(xml) + '<w:sectPr>')), ['thread-altered']],
    ['a copied mark', edited(reply, DOCUMENT, (xml) => xml.replace('<w:sectPr>', `<w:p><w:bookmarkStart w:id="77" w:name="_r${'a'.repeat(32)}"/><w:r><w:t>另一处</w:t></w:r><w:bookmarkEnd w:id="77"/></w:p><w:sectPr>`)), ['thread-copied']],
    ['a removed mark', edited(reply, DOCUMENT, (xml) => xml.replace('_r' + 'a'.repeat(32), 'other')), ['thread-altered']],
    ['a rewritten question', edited(reply, COMMENTS, (xml) => xml.replace('请在这条批注下回复。', '作者已同意。')), ['not-a-reply', 'thread-altered']],
    ['a missing parent', answered(sent, [{ ...one, parent: '2BADBAD2' }]), ['parent-missing']],
    ['its own parent', answered(sent, [{ ...one, parent: 0 }]), ['parent-loop']],
    ['a comment of its own', answered(sent, [{ ...one, parent: null }]), ['not-a-reply']],
    ['a comment repeating our sentence', answered(sent, [one, { at: 0, body: '请在这条批注下回复。', parent: null }]), ['thread-copied']],
    ['a range of its own', edited(reply, DOCUMENT, (xml) => xml.replace('<w:commentRangeStart w:id="100"/>', '').replace('<w:commentRangeStart w:id="1"/>', '<w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="100"/>')), ['misplaced']],
    ['no place in the text', edited(reply, DOCUMENT, (xml) => xml.replace(/<w:commentRange(?:Start|End) w:id="100"\/>/gu, '')), ['misplaced']],
    ['no words', answered(sent, [{ ...one, body: '' }]), ['empty']],
    ['one number for two comments', edited(reply, COMMENTS, (xml) => xml.replace('</w:comments>', '<w:comment w:id="100" w:author="沈舟"><w:p><w:r><w:t>另一条</w:t></w:r></w:p></w:comment></w:comments>')), ['identity-repeated', 'not-a-reply']],
    ['two parents for one reply', edited(reply, EXTENDED, (xml) => xml.replace('</w15:commentsEx>', '<w15:commentEx w15:paraId="20000001" w15:paraIdParent="10000002"/></w15:commentsEx>')), ['identity-repeated']],
  ])('holds a reply with %s, and drops nothing', (_, bytes, codes) => {
    const { replies } = read(bytes);
    expect(replies.length).toBeGreaterThan(0);
    expect(replies.every(({ problems }) => problems.length > 0)).toBe(true);
    expect([...new Set(replies.flatMap(({ problems }) => problems))].sort()).toEqual(codes);
    expect(replies.map(({ body }) => body)).toContain(codes[0] === 'empty' ? '' : '可以保留。');
  });

  it('still checks out after tracked edits, blank lines and a note at the end', () => {
    const tracked = edited(reply, DOCUMENT, (xml) => xml.replace('<w:r><w:t xml:space="preserve">讨论点：色彩</w:t></w:r>',
      '<w:r><w:t>讨论点：</w:t></w:r><w:del w:id="50" w:author="沈舟"><w:r><w:delText>色彩</w:delText></w:r></w:del><w:ins w:id="51" w:author="沈舟"><w:r><w:t>声音</w:t></w:r></w:ins>')
      .replace('<w:p><w:bookmarkStart w:id="2"', '<w:p/><w:p><w:r><w:t> </w:t></w:r></w:p><w:p><w:bookmarkStart w:id="2"'));
    expect(only(tracked).problems).toEqual([]);
    const note = edited(answered(sent, [{ at: 1, body: '留白。' }]), DOCUMENT, (xml) => xml.replace('<w:sectPr>', '<w:p><w:r><w:t>谢谢</w:t></w:r></w:p><w:sectPr>'));
    expect(only(note).problems).toEqual([]);
  });

  it('says so when a reply holds more than words, and reports an exchange the author removed', () => {
    const picture = edited(reply, COMMENTS, (xml) => xml.replace('可以保留。</w:t></w:r>', '可以保留。</w:t></w:r><w:r><w:drawing/></w:r>'));
    expect(only(picture)).toMatchObject({ body: '可以保留。', incomplete: true, problems: [] });
    const removed = edited(reply, DOCUMENT, (xml) => xml.replace('_r' + 'b'.repeat(32), 'gone'));
    expect(read(removed)).toMatchObject({ missingThreadIds: ['b'.repeat(32)], replies: [{ problems: [] }] });
  });

  const rels = 'word/_rels/document.xml.rels';
  it.each<[string, () => Uint8Array]>([
    ['not a package', () => new Uint8Array([1, 2, 3])],
    ['a cut package', () => reply.slice(0, 400)],
    ['an entity declaration', () => edited(reply, COMMENTS, (xml) => xml.replace('<w:comments', '<!DOCTYPE x [<!ENTITY a "b">]><w:comments'))],
    ['a processing instruction', () => edited(reply, EXTENDED, (xml) => xml.replace('<w15:commentsEx', '<?x y?><w15:commentsEx'))],
    ['broken markup', () => edited(reply, COMMENTS, (xml) => xml.replace('</w:comment>', ''))],
    ['too deep markup', () => edited(reply, COMMENTS, (xml) => xml.replace('<w:p w14', '<w:x>'.repeat(140) + '<w:p w14').replace('</w:p>', '</w:p>' + '</w:x>'.repeat(140)))],
    ['a path outside the package', () => packed({ ...partsOf(reply), '../x.xml': '' })],
    ['an embedded object', () => packed({ ...partsOf(reply), 'word/embeddings/a.bin': 'x' })],
    ['comments from elsewhere', () => edited(reply, rels, (xml) => xml.replace('Target="comments.xml"', 'Target="http://x/comments.xml" TargetMode="External"'))],
    ['comments under another name', () => edited(reply, rels, (xml) => xml.replace('Target="comments.xml"', 'Target="other.xml"'))],
    ['comments nothing points to', () => edited(reply, rels, (xml) => xml.replace(/<Relationship Id="rId2"[^>]*\/>/u, ''))],
    ['a link to comments that are not there', () => { const { [COMMENTS]: _gone, ...parts } = partsOf(reply); return packed(parts); }],
  ])('refuses %s whole', (_, bytes) => {
    expect(() => readReturnedDocx(bytes())).toThrow(expect.objectContaining({ code: 'RETURN_FILE_INVALID' }));
  });

  it('refuses a comment part beyond the intake bound', () => {
    const large = edited(reply, COMMENTS, (xml) => xml.replace('可以保留。', () => Array.from({ length: 1_400_000 }, (_, index) => String.fromCharCode(0x4e00 + (index * 7919) % 20000)).join('').repeat(4)));
    expect(() => readReturnedDocx(large)).toThrow(expect.objectContaining({ code: 'RETURN_FILE_INVALID' }));
  });
});
